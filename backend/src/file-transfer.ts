import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, open, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import type pg from 'pg'
import { MAX_FILE_BYTES } from '../../shared/file-policy.js'
import type { Scanner } from './clamav.js'
import { fileName, validateFile } from './file-format.js'
import { producerAccess, producerSessionJoin, producerSessionScope } from './invitations.js'
import { tokenDigest } from './mail-crypto.js'
import { visibleCustomers } from './portfolio.js'
import { missingRequest, RequestError, transaction, type Actor, type Database } from './request-data.js'
import { objectKeys, type Storage } from './storage.js'

type Access = { workspace_id:string; request_id:string; customer_id:string; invitation_id:string }
type FileResult = { id:string; version:number; deduplicated:boolean }
type Upload = { token:string; session:string; item:string; attempt:string; name:string; body:Readable; size?:number }
export type FileServices = { store:Storage; scan:Scanner }
const denied = () => new RequestError(404,'upload_unavailable','Bu belge kalemine yükleme erişimi kapalı.')
const mismatch = () => new RequestError(409,'attempt_mismatch','Bu yükleme denemesi başka bir belgeye veya içeriğe ait. Dosyayı yeniden seçin.')
export const tooLarge = () => new RequestError(413,'file_too_large','Dosya boyutu en fazla 25 MB olabilir.')
const incomplete = () => new RequestError(400,'upload_incomplete','Dosya boş veya aktarım tamamlanamadı.')

async function uploadAccess(db: Database,input: Upload,lock = false) {
  const { rows:[access] } = await db.query<Access>(`
    SELECT r.workspace_id,r.id AS request_id,r.customer_id,i.id AS invitation_id
    FROM invitations i
    JOIN requests r ON (r.workspace_id,r.id) = (i.workspace_id,i.request_id)
    JOIN customers c ON (c.workspace_id,c.id) = (r.workspace_id,r.customer_id)
    ${producerSessionJoin}
    JOIN document_items d ON (d.workspace_id,d.request_id) = (r.workspace_id,r.id)
    WHERE ${producerAccess} AND ${producerSessionScope} AND d.id = $3
    ${lock ? 'FOR UPDATE OF i,d FOR SHARE OF s' : ''}
  `,[tokenDigest(input.token),tokenDigest(input.session),input.item])
  if (!access) throw denied()
  return access
}

async function scopeAtCommit(db: pg.PoolClient,input: Upload,access: Access) {
  // Match invitation management's lock order: request and customer, then invitation.
  await db.query(`
    SELECT r.id FROM requests r JOIN customers c ON (c.workspace_id,c.id) = (r.workspace_id,r.customer_id)
    WHERE (r.workspace_id,r.id) = ($1,$2) FOR UPDATE OF r,c
  `,[access.workspace_id,access.request_id])
  return uploadAccess(db,input,true)
}

async function spool(body: Readable,path: string,expected?: number) {
  const file = await open(path,'wx',0o600)
  const hash = createHash('sha256')
  const deadline = AbortSignal.timeout(180_000)
  function abort() { body.destroy(incomplete()) }
  deadline.addEventListener('abort',abort,{ once:true })
  let size = 0
  try {
    for await (const chunk of body.iterator({ destroyOnReturn:false })) {
      size += chunk.length
      if (size > MAX_FILE_BYTES) throw tooLarge()
      hash.update(chunk)
      await file.writeFile(chunk)
    }
    if (!size || (expected !== undefined && size !== expected)) throw incomplete()
    return { size,digest:hash.digest('hex') }
  } catch (error) {
    if (error instanceof RequestError) throw error
    if (body.destroyed) throw incomplete()
    throw new RequestError(503,'upload_unavailable','Yükleme geçici olarak işlenemedi.')
  } finally {
    deadline.removeEventListener('abort',abort)
    await file.close()
  }
}

async function existing(db: Database,access: Access,attempt: string) {
  const { rows:[row] } = await db.query<FileResult>(`
    SELECT v.id,v.version_number AS version,a.deduplicated FROM upload_attempts a JOIN file_versions v
      ON (v.workspace_id,v.request_id,v.item_id,v.id) = (a.workspace_id,a.request_id,a.item_id,a.version_id)
    WHERE (a.workspace_id,a.id) = ($1,$2)
  `,[access.workspace_id,attempt])
  return row
}

export async function saveUpload(pool: pg.Pool,uploads: pg.Pool,services: FileServices,input: Upload) {
  const access = await uploadAccess(pool,input)
  if (input.size !== undefined && input.size > MAX_FILE_BYTES) throw tooLarge()
  const file = fileName(input.name)
  const attemptArgs = [access.workspace_id,input.attempt,access.request_id,input.item]
  await pool.query(`
    INSERT INTO upload_attempts (workspace_id,id,request_id,item_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING
  `,attemptArgs)
  if (!(await pool.query('SELECT 1 FROM upload_attempts WHERE (workspace_id,id,request_id,item_id) = ($1,$2,$3,$4)',attemptArgs)).rowCount) throw mismatch()

  const ledger = randomUUID()
  await pool.query('INSERT INTO upload_objects (id) VALUES ($1)',[ledger])
  const keys = objectKeys(ledger)
  const directory = await mkdtemp(join(process.env.UPLOAD_TMP_DIR || tmpdir(),'dosyahat-upload-'))
  const path = join(directory,'body')
  try {
    return await transaction(uploads,async db => {
      const claim = await db.query('SELECT 1 FROM upload_objects WHERE id = $1 FOR UPDATE',[ledger])
      if (!claim.rowCount) throw new RequestError(503,'upload_unavailable','Yükleme geçici olarak işlenemedi.')
      const { size,digest } = await spool(input.body,path,input.size)
      const bound = await pool.query(`
        UPDATE upload_attempts SET content_sha256 = $5 WHERE (workspace_id,id,request_id,item_id) = ($1,$2,$3,$4)
          AND (content_sha256 IS NULL OR content_sha256 = $5)
      `,[...attemptArgs,digest])
      if (!bound.rowCount) throw mismatch()

      // A replay of an already committed result does not depend on the scanner or object store.
      if (!(await existing(pool,access,input.attempt))) {
        await services.store.put(keys.staging,path,size)
        await validateFile(path,file.type)
        await services.scan(path)
        await services.store.promote(keys.staging,keys.permanent)
      }
      const active = await scopeAtCommit(db,input,access)
      let result = await existing(db,active,input.attempt)
      if (!result) {
        const { rows:[current] } = await db.query<{ id:string; version_number:number; content_sha256:string; review_status:string }>(`
          SELECT id,version_number,content_sha256,review_status FROM file_versions
          WHERE (workspace_id,request_id,item_id) = ($1,$2,$3) ORDER BY version_number DESC LIMIT 1
        `,[active.workspace_id,active.request_id,input.item])
        if (current?.content_sha256 === digest) {
          if (current.review_status === 'revision_requested') throw new RequestError(409,'different_content_required','Revizyon için içeriği farklı bir dosya yükleyin.')
          result = { id:current.id,version:current.version_number,deduplicated:true }
        } else {
          const version = (current?.version_number ?? 0) + 1
          const { rows:[created] } = await db.query<{ id:string }>(`
            INSERT INTO file_versions (workspace_id,request_id,item_id,version_number,object_key,file_name,content_type,size_bytes,content_sha256)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id
          `,[active.workspace_id,active.request_id,input.item,version,keys.permanent,file.name,file.mime,size,digest])
          result = { id:created.id,version,deduplicated:false }
          await db.query(`
            UPDATE requests SET status = 'open',updated_at = now()
            WHERE (workspace_id,id) = ($1,$2) AND status = 'completed'
          `,[active.workspace_id,active.request_id])
          await db.query(`
            INSERT INTO audit_events (workspace_id,actor_kind,actor_invitation_id,customer_id,request_id,item_id,version_id,action)
            VALUES ($1,'invitation',$2,$3,$4,$5,$6,'file.uploaded')
          `,[active.workspace_id,active.invitation_id,active.customer_id,active.request_id,input.item,result.id])
        }
        await db.query('UPDATE upload_attempts SET version_id = $3,deduplicated = $4 WHERE (workspace_id,id) = ($1,$2)',
          [active.workspace_id,input.attempt,result.id,result.deduplicated])
      }
      await db.query('UPDATE upload_objects SET cleanup_after = now() WHERE id = $1',[ledger])
      return result
    })
  } finally {
    await unlink(path).catch(() => {})
    await rmdir(directory).catch(() => {})
  }
}

export async function cleanupUploads(pool: pg.Pool,store: Storage,limit = 10) {
  for (let index = 0; index < limit; index++) {
    const cleaned = await transaction(pool,async db => {
      const { rows:[row] } = await db.query<{ id:string }>(`
        SELECT id FROM upload_objects WHERE cleanup_after <= now()
        ORDER BY cleanup_after,id LIMIT 1 FOR UPDATE SKIP LOCKED
      `)
      if (!row) return false
      const { staging,permanent } = objectKeys(row.id)
      const { rows } = await db.query<{ object_key:string }>('SELECT object_key FROM file_versions WHERE object_key = ANY($1::text[])',[[staging,permanent]])
      for (const key of [staging,permanent]) if (!rows.some(row => row.object_key === key)) await store.remove(key)
      await db.query('DELETE FROM upload_objects WHERE id = $1',[row.id])
      return true
    })
    if (!cleaned) return
  }
}

export async function openDownload(pool: pg.Pool,store: Storage,actor: Actor,requestId: string,versionId: string) {
  const { rows:[file] } = await pool.query<{
    id:string; item_id:string; customer_id:string; object_key:string; file_name:string; content_type:string;
  }>(`
    WITH visible AS (${visibleCustomers})
    SELECT v.id,v.item_id,r.customer_id,v.object_key,v.file_name,v.content_type
    FROM file_versions v JOIN requests r ON (r.workspace_id,r.id) = (v.workspace_id,v.request_id)
    JOIN visible c ON c.id = r.customer_id WHERE (v.workspace_id,v.request_id,v.id) = ($2,$3,$4)
  `,[actor.user_id,actor.workspace_id,requestId,versionId])
  if (!file) throw missingRequest()
  const body = await store.get(file.object_key)
  try {
    await pool.query(`
      INSERT INTO audit_events (workspace_id,actor_kind,actor_user_id,customer_id,request_id,item_id,version_id,action)
      VALUES ($1,'membership',$2,$3,$4,$5,$6,'file.download_started')
    `,[actor.workspace_id,actor.user_id,file.customer_id,requestId,file.item_id,file.id])
    return { body,name:file.file_name,type:file.content_type }
  } catch (error) {
    body.destroy()
    throw error
  }
}
