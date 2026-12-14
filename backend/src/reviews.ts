import type pg from 'pg'
import { MAX_REVIEW_REASON } from '../../shared/review-policy.js'
import { latestReview, lockRequest, RequestError, transaction, type Actor } from './request-data.js'

export function decideVersion(pool: pg.Pool, actor: Actor, request: string, item: string, version: string,
  decision: 'accepted'|'revision_requested', rawReason = '') {
  const reason = rawReason.trim()
  if (decision === 'revision_requested' && (!reason || reason.length > MAX_REVIEW_REASON)) {
    throw new RequestError(400,'invalid_reason','Revizyon gerekçesi zorunludur ve en fazla 1.000 karakter olabilir.')
  }
  return transaction(pool,async db => {
    const scope = await lockRequest(db,actor,request)
    const itemArgs = [actor.workspace_id,request,item]
    const locked = await db.query('SELECT 1 FROM document_items WHERE (workspace_id,request_id,id)=($1,$2,$3) FOR UPDATE',itemArgs)
    if (!locked.rowCount) throw new RequestError(404,'item_not_found','Belge kalemi bulunamadı.')
    const { rows:[current] } = await db.query<{id:string;review_status:string}>(`
      SELECT id,review_status FROM file_versions WHERE (workspace_id,request_id,item_id)=($1,$2,$3)
      ORDER BY version_number DESC LIMIT 1
    `,itemArgs)
    if (scope.status !== 'open' || current?.id !== version || current.review_status !== 'in_review') {
      throw new RequestError(409,'review_changed','Güncel sürüm veya inceleme kararı değişti. Güncel bilgileri kontrol edin.')
    }
    await db.query(`
      UPDATE file_versions SET review_status=$5,reviewer_user_id=$6,reviewed_at=now(),revision_reason=$7
      WHERE (workspace_id,request_id,item_id,id)=($1,$2,$3,$4)
    `,[...itemArgs,version,decision,actor.user_id,decision === 'revision_requested' ? reason : null])
    await db.query(`
      UPDATE requests SET updated_at=now(),status=CASE WHEN NOT EXISTS (
        SELECT 1 FROM document_items d ${latestReview}
        WHERE (d.workspace_id,d.request_id)=($1,$2) AND review_status IS DISTINCT FROM 'accepted'
      ) THEN 'completed' ELSE 'open' END WHERE (workspace_id,id)=($1,$2)
    `,itemArgs.slice(0,2))
    await db.query(`
      INSERT INTO audit_events (workspace_id,request_id,item_id,version_id,customer_id,actor_kind,actor_user_id,action,details)
      VALUES ($1,$2,$3,$4,$5,'membership',$6,$7,jsonb_build_object('reason',$8::text))
    `,[...itemArgs,version,scope.customer_id,actor.user_id,'file.'+decision,decision === 'revision_requested' ? reason : null])
  })
}
