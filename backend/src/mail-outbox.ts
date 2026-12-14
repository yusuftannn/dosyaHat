import type pg from 'pg'
import { activeInvitation, producerAccess, recipientAccess } from './invitations.js'
import { unseal } from './mail-crypto.js'
import { latestReview, transaction } from './request-data.js'

const localDate = "coalesce($1::date,(now() AT TIME ZONE 'Europe/Istanbul')::date)"
const missingDocuments = `EXISTS (SELECT 1 FROM document_items d ${latestReview}
  WHERE (d.workspace_id,d.request_id) = (r.workspace_id,r.id) AND review_status IS DISTINCT FROM 'accepted')`

export async function scheduleReminders(pool: pg.Pool, testDate?: string) {
  const result = await pool.query(`
    WITH eligible AS (
      SELECT DISTINCT ON (i.workspace_id,r.id) i.workspace_id,i.id,r.id AS request_id,r.due_date
      ${activeInvitation} AND r.status = 'open' AND r.due_date = ${localDate} + 1 AND ${missingDocuments}
      ORDER BY i.workspace_id,r.id,i.created_at DESC,i.id
    )
    INSERT INTO mail_jobs (workspace_id,invitation_id,kind,dedupe_key,reminder_date,expires_at)
    SELECT workspace_id,id,'reminder','reminder:' || workspace_id || ':' || request_id || ':' || due_date,
      due_date - 1,(due_date::timestamp AT TIME ZONE 'Europe/Istanbul') FROM eligible
    ON CONFLICT (dedupe_key) DO NOTHING
  `,[testDate ?? null])
  return result.rowCount ?? 0
}

type Job = { id:string; workspace_id:string; invitation_id:string; kind:'invitation'|'verification'|'reminder';
  dedupe_key:string; payload:string | null; challenge_id:string | null; attempts:number }
export type Mail = { to:string; subject:string; text:string }
type SendMail = (mail: Mail) => Promise<void>

export async function deliverNext(pool: pg.Pool,key: Buffer,origin: string,send: SendMail,testDate?: string) {
  return transaction(pool,async db => {
    await db.query(`
      UPDATE mail_jobs SET status = 'cancelled',payload = NULL,failure_code = 'expired'
      WHERE id IN (SELECT id FROM mail_jobs WHERE status = 'queued' AND expires_at <= now() FOR UPDATE SKIP LOCKED)
    `)
    const { rows:[job] } = await db.query<Job>(`
      SELECT * FROM mail_jobs WHERE status = 'queued' AND available_at <= now()
      ORDER BY available_at,created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
    `)
    if (!job) return false
    const { rows:[recipient] } = await db.query<{ email:string; kind:string; language?:string }>(`
      SELECT i.email,i.kind,p.language FROM invitations i
      LEFT JOIN delivery_packages p ON (p.workspace_id,p.id)=(i.workspace_id,i.package_id)
      JOIN requests r ON r.workspace_id=i.workspace_id AND r.id=coalesce(i.request_id,p.request_id)
      JOIN customers c ON (c.workspace_id,c.id)=(r.workspace_id,r.customer_id)
      WHERE (${producerAccess} OR ${recipientAccess}) AND (i.workspace_id,i.id) = ($2,$3)
      AND ($4 <> 'verification' OR EXISTS (SELECT 1 FROM producer_challenges code
        WHERE (code.workspace_id,code.invitation_id,code.challenge_id) = (i.workspace_id,i.id,$5)
          AND code.expires_at > now() AND code.consumed_at IS NULL))
      AND ($4 <> 'reminder' OR (i.kind = 'producer' AND r.status = 'open' AND r.due_date = ${localDate} + 1 AND ${missingDocuments}))
    `,[testDate ?? null,job.workspace_id,job.invitation_id,job.kind,job.challenge_id])
    if (!recipient) {
      await db.query("UPDATE mail_jobs SET status = 'cancelled',payload = NULL,failure_code = 'no_longer_eligible' WHERE id = $1",[job.id])
      return true
    }
    let mail: Mail
    try {
      if (job.kind === 'reminder') {
        mail = { to:recipient.email,subject:'DosyaHat · Belge hatırlatması',
          text:'Belge talebinizin son tarihi yarın. Eksik kalemleri önceki DosyaHat davet bağlantınızdan görüntüleyebilirsiniz.' }
      } else {
        if (!job.payload) throw Error()
        const secret = unseal(key,job.dedupe_key,job.payload)
        if (recipient.kind === 'recipient' && job.kind === 'invitation') {
          mail = { to:recipient.email,subject:recipient.language === 'en' ? 'DosyaHat · Delivery package' : 'DosyaHat · Teslim paketi',
            text:(recipient.language === 'en' ? 'Open your delivery package:\n' : 'Teslim paketinizi açın:\n') + origin + '/alici-erisim#' + secret }
        } else if (recipient.kind === 'recipient' && recipient.language === 'en') {
          mail = { to:recipient.email,subject:'DosyaHat · Verification code',text:'Verification code: ' + secret + '\nExpires in 10 minutes.' }
        } else mail = job.kind === 'invitation'
          ? { to:recipient.email,subject:'DosyaHat · Belge talebi daveti',
            text:'Talebinizi açmak ve e-posta doğrulaması yapmak için bağlantıyı izleyin:\n' + origin + '/uretici-erisim#' + secret }
          : { to:recipient.email,subject:'DosyaHat · Doğrulama kodu',text:'Doğrulama kodunuz: ' + secret + '\nKod 10 dakika geçerlidir.' }
      }
    } catch {
      await db.query("UPDATE mail_jobs SET status = 'failed',payload = NULL,failure_code = 'invalid_payload' WHERE id = $1",[job.id])
      return true
    }
    try {
      await send(mail)
    } catch {
      const attempts = job.attempts + 1
      await db.query(`
        UPDATE mail_jobs SET attempts = $2,status = CASE WHEN $2 >= 4 THEN 'failed' ELSE 'queued' END,
          available_at = now() + make_interval(secs => $3),failure_code = 'smtp_failed',
          payload = CASE WHEN $2 >= 4 THEN NULL ELSE payload END WHERE id = $1
      `,[job.id,attempts,15 * 2 ** job.attempts])
      return true
    }
    await db.query(`
      UPDATE mail_jobs SET status = 'sent', attempts = attempts + 1, payload = NULL, sent_at = now(),failure_code = NULL
      WHERE id = $1
    `,[job.id])
    return true
  })
}
