import type pg from 'pg'
import { seal,opaqueToken,tokenDigest } from './mail-crypto.js'
import { findInvitation,producerSessionJoin,producerSessionScope,recipientAccess } from './invitations.js'
import { lockRequest,missingRequest,RequestError,transaction,type Actor,type Database } from './request-data.js'
import { visibleCustomers } from './portfolio.js'
import { storageUnavailable,type Storage } from './storage.js'

export type Draft = { title:string; language:'tr'|'en'; email:string; items:{ itemId:string; versionId:string; displayName:string }[] }
const conflict = (message:string) => new RequestError(409,'package_conflict',message)
const closed = () => new RequestError(404,'package_closed','Paket bağlantısı geçersiz veya paylaşım kapalı.')

export async function listDelivery(db: Database,actor: Actor,request:string) {
  const { rows:[row] } = await db.query(`
    WITH visible AS (${visibleCustomers})
    SELECT coalesce((SELECT json_agg(x ORDER BY x.created_at DESC,x.id) FROM (
      SELECT p.id,p.title,p.language,p.recipient_email AS email,p.published_at AS "publishedAt",p.created_at,
        coalesce(c."archivedAt" IS NULL AND i.revoked_at IS NULL AND i.expires_at > now(),false) AS "shareActive",
        j.status AS "mailStatus",
        coalesce((SELECT json_agg(json_build_object('itemId',l.item_id,'versionId',l.version_id,'displayName',l.display_name,
          'fileName',v.file_name,'versionNumber',v.version_number) ORDER BY l.position)
          FROM package_items l JOIN file_versions v
            ON (v.workspace_id,v.request_id,v.item_id,v.id)=(l.workspace_id,l.request_id,l.item_id,l.version_id)
          WHERE (l.workspace_id,l.package_id)=(p.workspace_id,p.id)),'[]') AS items
      FROM delivery_packages p LEFT JOIN invitations i ON (i.workspace_id,i.package_id)=(p.workspace_id,p.id)
      LEFT JOIN mail_jobs j ON (j.workspace_id,j.invitation_id)=(i.workspace_id,i.id) AND j.kind='invitation'
      WHERE (p.workspace_id,p.request_id)=(r.workspace_id,r.id)
    ) x),'[]') AS packages
    FROM requests r JOIN visible c ON c.id=r.customer_id WHERE (r.workspace_id,r.id)=($2,$3)
  `,[actor.user_id,actor.workspace_id,request])
  if (!row) throw missingRequest()
  return row.packages
}

function requireCompleted(status:string) {
  if (status !== 'completed') throw conflict('Teslim paketi için talep Tamamlandı durumunda olmalıdır.')
}

async function validateSelection(db: Database,actor: Actor,request:string,items:Draft['items']) {
  const ids = items.map(item=>item.itemId)
  if (!ids.length || new Set(ids).size !== ids.length) throw conflict('Her kalemden bir sürüm seçin ve pakete en az bir belge ekleyin.')
  const { rows } = await db.query<{item_id:string;id:string;name:string;object_key:string;review_status:string}>(`
    SELECT d.id AS item_id,d.name,v.id,v.object_key,v.review_status
    FROM document_items d JOIN LATERAL (
      SELECT id,object_key,review_status FROM file_versions
      WHERE (workspace_id,request_id,item_id)=(d.workspace_id,d.request_id,d.id) ORDER BY version_number DESC LIMIT 1
    ) v ON true WHERE (d.workspace_id,d.request_id)=($1,$2) AND d.id=ANY($3::uuid[])
  `,[actor.workspace_id,request,ids])
  const versions = new Map(rows.map(row=>[row.item_id,row]))
  return items.map(item=>{
    const version = versions.get(item.itemId)
    if (!version || version.id !== item.versionId || version.review_status !== 'accepted') {
      throw conflict('Seçili sürümlerden biri güncel ve kabul edilmiş değil. Belge seçimini güncelleyin.')
    }
    return version
  })
}

async function lockPackage(db:Database,actor:Actor,request:string,id:string) {
  const { rows:[packet] } = await db.query<{ published_at:Date|null; recipient_email:string; language:string }>(`
    SELECT published_at,recipient_email,language FROM delivery_packages WHERE (workspace_id,request_id,id)=($1,$2,$3) FOR UPDATE
  `,[actor.workspace_id,request,id])
  if (!packet) throw new RequestError(404,'package_not_found','Teslim paketi bulunamadı.')
  return packet
}

export function saveDraft(pool:pg.Pool,actor:Actor,request:string,draft:Draft,id?:string) {
  return transaction(pool,async db=>{
    const scope = await lockRequest(db,actor,request)
    requireCompleted(scope.status)
    if (id && (await lockPackage(db,actor,request,id)).published_at) throw conflict('Yayımlanmış paket düzenlenemez.')
    const versions = await validateSelection(db,actor,request,draft.items)
    const labels = draft.items.map((item,index)=>item.displayName.trim() || (draft.language === 'tr' ? versions[index].name : ''))
    if (!draft.title.trim() || labels.some(label=>!label)) throw new RequestError(400,'invalid_package_labels','Paket başlığı ve İngilizce belgeler için görünen ad zorunludur.')
    const fields = [actor.workspace_id,request,draft.title.trim(),draft.language,draft.email]
    let packet = id
    if (packet) {
      await db.query('UPDATE delivery_packages SET title=$3,language=$4,recipient_email=$5,updated_at=now() WHERE (workspace_id,request_id,id)=($1,$2,$6)',[...fields,packet])
      await db.query('DELETE FROM package_items WHERE (workspace_id,request_id,package_id)=($1,$2,$3)',[actor.workspace_id,request,packet])
    } else {
      const result = await db.query<{id:string}>('INSERT INTO delivery_packages (workspace_id,request_id,title,language,recipient_email) VALUES ($1,$2,$3,$4,$5) RETURNING id',fields)
      packet = result.rows[0].id
    }
    await db.query(`
      INSERT INTO package_items (workspace_id,request_id,package_id,item_id,version_id,display_name,position)
      SELECT $1,$2,$3,x.item_id,x.version_id,x.label,x.position FROM unnest($4::uuid[],$5::uuid[],$6::text[]) WITH ORDINALITY x(item_id,version_id,label,position)
    `,[actor.workspace_id,request,packet,draft.items.map(item=>item.itemId),draft.items.map(item=>item.versionId),labels])
    return { id:packet }
  })
}

async function packageAudit(db:Database,actor:Actor,request:string,customer:string,id:string,action:string) {
  await db.query(`INSERT INTO audit_events (workspace_id,request_id,customer_id,package_id,actor_kind,actor_user_id,action)
    VALUES ($1,$2,$3,$4,'membership',$5,$6)`,[actor.workspace_id,request,customer,id,actor.user_id,action])
}

export function publish(pool:pg.Pool,actor:Actor,request:string,id:string,key?:Buffer,store?:Storage) {
  return transaction(pool,async db=>{
    const scope = await lockRequest(db,actor,request)
    const packet = await lockPackage(db,actor,request,id)
    if (packet.published_at) throw conflict('Paket zaten yayımlandı.')
    requireCompleted(scope.status)
    if (!key || !store) throw storageUnavailable()
    if (!packet.recipient_email) throw conflict('Taslağı alıcı e-posta adresiyle kaydedin.')
    const { rows } = await db.query<Draft['items'][number]>(`SELECT item_id AS "itemId",version_id AS "versionId",display_name AS "displayName"
      FROM package_items WHERE (workspace_id,request_id,package_id)=($1,$2,$3) ORDER BY position`,[actor.workspace_id,request,id])
    const versions = await validateSelection(db,actor,request,rows)
    for (const version of versions) {
      try { if (store.check) await store.check(version.object_key); else (await store.get(version.object_key)).destroy() }
      catch (error) {
        if (error instanceof RequestError && error.statusCode === 404) throw conflict('Seçili dosyalardan biri depoda bulunamadı. Paket yayımlanmadı.')
        throw error
      }
    }
    await db.query(`
      UPDATE delivery_packages p SET published_at=now(),updated_at=now(),
        snapshot=jsonb_build_object('customer',c.name,'facility',f.name,'period',rp.name)
      FROM requests r JOIN customers c ON (c.workspace_id,c.id)=(r.workspace_id,r.customer_id)
      JOIN facilities f ON (f.workspace_id,f.id)=(r.workspace_id,r.facility_id)
      JOIN reporting_periods rp ON (rp.workspace_id,rp.id)=(r.workspace_id,r.period_id)
      WHERE (r.workspace_id,r.id)=($1,$2) AND (p.workspace_id,p.request_id,p.id)=($1,$2,$3)
    `,[actor.workspace_id,request,id])
    const token = opaqueToken()
    const { rows:[invite] } = await db.query<{id:string}>(`
      INSERT INTO invitations (workspace_id,kind,package_id,email,token_digest,expires_at)
      VALUES ($1,'recipient',$2,$3,$4,now()+interval '7 days') RETURNING id
    `,[actor.workspace_id,id,packet.recipient_email,tokenDigest(token)])
    const job = 'invitation:' + invite.id
    await db.query(`INSERT INTO mail_jobs (workspace_id,invitation_id,kind,dedupe_key,payload,expires_at)
      VALUES ($1,$2,'invitation',$3,$4,now()+interval '24 hours')`,[actor.workspace_id,invite.id,job,seal(key,job,token)])
    await packageAudit(db,actor,request,scope.customer_id,id,'package.published')
  })
}

export function revoke(pool:pg.Pool,actor:Actor,request:string,id:string) {
  return transaction(pool,async db=>{
    const scope = await lockRequest(db,actor,request)
    if (!(await lockPackage(db,actor,request,id)).published_at) throw conflict('Taslak paketin paylaşımı yok.')
    const result = await db.query(`UPDATE invitations SET revoked_at=now()
      WHERE (workspace_id,package_id)=($1,$2) AND revoked_at IS NULL`,[actor.workspace_id,id])
    if (result.rowCount) await packageAudit(db,actor,request,scope.customer_id,id,'package.revoked')
  })
}

const recipientJoins = `
  FROM invitations i JOIN delivery_packages p ON (p.workspace_id,p.id)=(i.workspace_id,i.package_id)
  JOIN requests r ON (r.workspace_id,r.id)=(p.workspace_id,p.request_id)
  JOIN customers c ON (c.workspace_id,c.id)=(r.workspace_id,r.customer_id)
`
const selectedFiles = `
  JOIN package_items l ON (l.workspace_id,l.package_id)=(p.workspace_id,p.id)
  JOIN file_versions v ON (v.workspace_id,v.request_id,v.item_id,v.id)=(l.workspace_id,l.request_id,l.item_id,l.version_id)
`

export async function recipientView(db:Database,token:string,session?:string) {
  if (!await findInvitation(db,token,false,'recipient')) throw closed()
  // Language is safe before verification; package content requires the session for this invitation.
  const { rows:[language] } = await db.query(`SELECT p.language ${recipientJoins}
    WHERE ${recipientAccess} AND i.token_digest=$1`,[tokenDigest(token)])
  if (!language) throw closed()
  if (!session) return { verified:false,language:language.language }
  const { rows:[packet] } = await db.query(`
    SELECT p.title,p.language,p.snapshot,p.published_at AS "publishedAt",
      json_agg(json_build_object('id',l.item_id,'displayName',l.display_name,'fileName',v.file_name,'size',v.size_bytes)
        ORDER BY l.position) AS items
    ${recipientJoins} ${producerSessionJoin} ${selectedFiles}
    WHERE ${recipientAccess} AND ${producerSessionScope}
    GROUP BY p.workspace_id,p.id
  `,[tokenDigest(token),tokenDigest(session)])
  return packet ? { verified:true,...packet } : { verified:false,language:language.language }
}

export async function recipientDownload(db:Database,store:Storage,token:string,session:string,item:string) {
  const { rows:[row] } = await db.query(`
    SELECT i.workspace_id,i.id AS invite_id,p.id AS package_id,r.id AS request_id,r.customer_id,l.item_id,l.version_id,
      v.object_key,v.file_name,v.content_type
    ${recipientJoins} ${producerSessionJoin} ${selectedFiles}
    WHERE ${recipientAccess} AND ${producerSessionScope} AND l.item_id=$3
  `,[tokenDigest(token),tokenDigest(session),item])
  if (!row) throw closed()
  const body = await store.get(row.object_key)
  try {
    await db.query(`
      INSERT INTO audit_events (workspace_id,actor_kind,actor_invitation_id,request_id,customer_id,package_id,item_id,version_id,action)
      VALUES ($1,'invitation',$2,$3,$4,$5,$6,$7,'package.download_started')
    `,[row.workspace_id,row.invite_id,row.request_id,row.customer_id,row.package_id,row.item_id,row.version_id])
    return { body,name:row.file_name as string,type:row.content_type as string }
  } catch (error) { body.destroy(); throw error }
}
