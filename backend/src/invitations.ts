import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import type pg from 'pg'
import { codeDigest, opaqueToken, seal, tokenDigest, tokenPattern } from './mail-crypto.js'
import type { FastifyRequest } from 'fastify'
import { audit, latestReview, lockRequest, RequestError, transaction, type Actor, type Database } from './request-data.js'

export const producerAccess = `i.kind = 'producer' AND i.revoked_at IS NULL AND i.expires_at > clock_timestamp()
  AND c.archived_at IS NULL AND r.status IN ('open','completed')`
export const producerSessionJoin = `JOIN producer_sessions s ON (s.workspace_id,s.invitation_id) = (i.workspace_id,i.id)`
export const producerSessionScope = `i.token_digest = $1 AND s.token_digest = $2 AND s.expires_at > clock_timestamp()`
export const producerCookie = 'dosyahat_producer'
export const recipientCookie = 'dosyahat_recipient'
export const recipientAccess = `i.kind = 'recipient' AND i.revoked_at IS NULL AND i.expires_at > clock_timestamp()
  AND c.archived_at IS NULL AND p.published_at IS NOT NULL`
export const recipientInvitation = `
  FROM invitations i
  JOIN delivery_packages p ON (p.workspace_id,p.id) = (i.workspace_id,i.package_id)
  JOIN requests r ON (r.workspace_id,r.id) = (p.workspace_id,p.request_id)
  JOIN customers c ON (c.workspace_id,c.id) = (r.workspace_id,r.customer_id)
  WHERE ${recipientAccess}
`
export function producerSession(request: FastifyRequest) {
  const token = request.cookies[producerCookie]
  return token && tokenPattern.test(token) ? token : undefined
}
export const activeInvitation = `
  FROM invitations i
  JOIN requests r ON (r.workspace_id,r.id) = (i.workspace_id,i.request_id)
  JOIN customers c ON (c.workspace_id,c.id) = (r.workspace_id,r.customer_id)
  WHERE ${producerAccess}
`

export function manageInvitation(pool: pg.Pool, actor: Actor, id: string, action: 'open' | 'renew' | 'revoke', email: string, key?: Buffer) {
  return transaction(pool, async db => {
    const request = await lockRequest(db, actor, id)
    const opening = action === 'open'
    if ((request.status === 'draft') !== opening) throw new RequestError(409, 'request_conflict',
      opening ? 'Talep zaten açılmış.' : 'Talep henüz açılmadı.')
    if (action !== 'revoke' && !key) throw new RequestError(503, 'mail_unavailable', 'E-posta kuyruğu yapılandırılmamış.')
    if (opening) {
      const result = await db.query('SELECT 1 FROM document_items WHERE workspace_id = $1 AND request_id = $2 LIMIT 1', [actor.workspace_id,id])
      if (!result.rowCount) throw new RequestError(409, 'request_conflict', 'Talebi açmak için en az bir belge kalemi ekleyin.')
      await db.query("UPDATE requests SET status = 'open', updated_at = now() WHERE workspace_id = $1 AND id = $2", [actor.workspace_id,id])
      await audit(db, actor, id, request.customer_id, 'request.opened')
    } else {
      const revoked = await db.query(`
        UPDATE invitations SET revoked_at = now()
        WHERE workspace_id = $1 AND request_id = $2 AND kind = 'producer' AND revoked_at IS NULL AND expires_at > now()
      `, [actor.workspace_id,id])
      if (revoked.rowCount) await audit(db, actor, id, request.customer_id, 'invitation.revoked')
    }
    if (action === 'revoke' || !key) return
    const token = opaqueToken()
    const invitation = await db.query<{ id: string }>(`
      INSERT INTO invitations (workspace_id,kind,request_id,email,token_digest,expires_at)
      VALUES ($1,'producer',$2,$3,$4,now() + interval '7 days') RETURNING id
    `, [actor.workspace_id,id,email,tokenDigest(token)])
    const invitationId = invitation.rows[0].id
    const jobKey = 'invitation:' + invitationId
    await db.query(`
      INSERT INTO mail_jobs (workspace_id,invitation_id,kind,dedupe_key,payload,expires_at)
      VALUES ($1,$2,'invitation',$3,$4,now() + interval '24 hours')
    `, [actor.workspace_id,invitationId,jobKey,seal(key,jobKey,token)])
    await audit(db, actor, id, request.customer_id, 'invitation.queued')
  })
}

type Invitation = { workspace_id: string; id: string }
export const findInvitation = async (db: Database, token: string, lock = false, purpose: 'producer'|'recipient' = 'producer') => {
  const { rows } = await db.query<Invitation>(`
    SELECT i.workspace_id,i.id ${purpose === 'producer' ? activeInvitation : recipientInvitation} AND i.token_digest = $1 ${lock ? 'FOR UPDATE OF i' : ''}
  `, [tokenDigest(token)])
  return rows[0]
}
const closed = () => new RequestError(404, 'invitation_closed', 'Bağlantı geçersiz veya erişim kapalı.')

export function issueCode(pool: pg.Pool, token: string, key: Buffer, purpose: 'producer'|'recipient' = 'producer') {
  return transaction(pool, async db => {
    const invite = await findInvitation(db, token, true,purpose)
    if (!invite) throw closed()
    const challenge = randomUUID()
    let code = ''
    do { code = String(randomInt(1_000_000)).padStart(6, '0') } while (code === '246810')
    const result = await db.query(`
      INSERT INTO producer_challenges (workspace_id,invitation_id,challenge_id,code_digest,expires_at)
      VALUES ($1,$2,$3,$4,now() + interval '10 minutes')
      ON CONFLICT (workspace_id,invitation_id) DO UPDATE SET challenge_id = excluded.challenge_id,
        code_digest = excluded.code_digest, expires_at = excluded.expires_at, requested_at = now(),
        failed_attempts = 0, consumed_at = NULL,
        issued_count = CASE WHEN producer_challenges.window_started_at <= now() - interval '1 hour'
          THEN 1 ELSE producer_challenges.issued_count + 1 END,
        window_started_at = CASE WHEN producer_challenges.window_started_at <= now() - interval '1 hour'
          THEN now() ELSE producer_challenges.window_started_at END
      WHERE producer_challenges.requested_at <= now() - interval '1 minute'
        AND (producer_challenges.window_started_at <= now() - interval '1 hour' OR producer_challenges.issued_count < 5)
    `, [invite.workspace_id,invite.id,challenge,codeDigest(key,challenge,code).toString('hex')])
    if (!result.rowCount) throw new RequestError(429, 'code_limited', 'Kod isteme sınırına ulaşıldı. Daha sonra tekrar deneyin.')
    const jobKey = 'verification:' + challenge
    await db.query(`
      INSERT INTO mail_jobs (workspace_id,invitation_id,kind,dedupe_key,payload,challenge_id,expires_at)
      VALUES ($1,$2,'verification',$3,$4,$5,now() + interval '10 minutes')
    `, [invite.workspace_id,invite.id,jobKey,seal(key,jobKey,code),challenge])
  })
}

export function verifyCode(pool: pg.Pool, token: string, code: string, key: Buffer, previous?: string, purpose: 'producer'|'recipient' = 'producer') {
  return transaction(pool, async db => {
    const invite = await findInvitation(db, token, true,purpose)
    if (!invite) throw closed()
    const args = [invite.workspace_id,invite.id]
    const { rows: [challenge] } = await db.query<{ challenge_id: string; code_digest: string }>(`
      SELECT challenge_id,code_digest FROM producer_challenges
      WHERE workspace_id = $1 AND invitation_id = $2 AND consumed_at IS NULL
        AND expires_at > now() AND failed_attempts < 5 FOR UPDATE
    `, args)
    if (!challenge) return undefined
    if (code === '246810' || !timingSafeEqual(codeDigest(key,challenge.challenge_id,code),Buffer.from(challenge.code_digest,'hex'))) {
      await db.query('UPDATE producer_challenges SET failed_attempts = failed_attempts + 1 WHERE workspace_id = $1 AND invitation_id = $2',args)
      return undefined
    }
    await db.query('UPDATE producer_challenges SET consumed_at = now() WHERE workspace_id = $1 AND invitation_id = $2',args)
    if (previous) await db.query(`DELETE FROM producer_sessions s USING invitations i
      WHERE (s.workspace_id,s.invitation_id)=(i.workspace_id,i.id) AND s.token_digest=$1 AND i.kind=$2`,[tokenDigest(previous),purpose])
    await db.query('DELETE FROM producer_sessions WHERE expires_at <= now()')
    const session = opaqueToken()
    const { rows: [created] } = await db.query<{ expires_at: Date }>(`
      INSERT INTO producer_sessions (workspace_id,invitation_id,token_digest,expires_at)
      SELECT workspace_id,id,$3,least(expires_at,now() + interval '12 hours')
      FROM invitations WHERE workspace_id = $1 AND id = $2 RETURNING expires_at
    `, [...args,tokenDigest(session)])
    return { token:session, expires:created.expires_at }
  })
}

export async function producerView(db: Database, token: string, session?: string) {
  const invite = await findInvitation(db,token)
  if (!invite) throw closed()
  if (!session) return { verified:false }
  const { rows: [request] } = await db.query(`
    SELECT r.status,r.due_date::text AS "dueDate",f.name AS facility,p.name AS period,
      coalesce((SELECT json_agg(fields ORDER BY fields.name) FROM (
        SELECT d.id,d.name,d.scope,fp.name AS product, review_status AS status, revision_reason AS reason
        FROM document_items d ${latestReview} LEFT JOIN facility_products fp
          ON (fp.workspace_id,fp.facility_id,fp.id) = (d.workspace_id,d.facility_id,d.product_id)
        WHERE (d.workspace_id,d.request_id) = (r.workspace_id,r.id)
      ) fields), '[]') AS items
    FROM invitations i
    JOIN requests r ON (r.workspace_id,r.id) = (i.workspace_id,i.request_id)
    JOIN customers c ON (c.workspace_id,c.id) = (r.workspace_id,r.customer_id)
    JOIN facilities f ON (f.workspace_id,f.id) = (r.workspace_id,r.facility_id)
    JOIN reporting_periods p ON (p.workspace_id,p.id) = (r.workspace_id,r.period_id)
    ${producerSessionJoin}
    WHERE ${producerAccess} AND ${producerSessionScope}
  `,[tokenDigest(token),tokenDigest(session)])
  return request ? { verified:true, request } : { verified:false }
}
