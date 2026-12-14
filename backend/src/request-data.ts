import type pg from 'pg'
import { visibleCustomers } from './portfolio.js'

export type Actor = { user_id: string; workspace_id: string }
export type Database = pg.Pool | pg.PoolClient
export type ItemInput = { name: string; productId?: string | null }
export type RequestInput = { customerId: string; facilityId: string; periodId: string; dueDate: string; items: ItemInput[] }
export type RequestListFilter = {
  customer?: string; period?: string; status?: string; page?: number
  overdue?: 'true'; sort?: 'due-asc' | 'due-desc'
}

export class RequestError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message) }
}
export const missingRequest = () => new RequestError(404, 'request_not_found', 'Talep bulunamadı.')
const conflict = (message: string) => new RequestError(409, 'request_conflict', message)
const invalid = (message: string) => new RequestError(400, 'invalid_request', message)

export async function transaction<T>(pool: pg.Pool, action: (client: pg.PoolClient) => Promise<T>) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await action(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

export const latestReview = `
  LEFT JOIN LATERAL (
    SELECT review_status, revision_reason FROM file_versions v
    WHERE (v.workspace_id,v.request_id,v.item_id) = (d.workspace_id,d.request_id,d.id)
    ORDER BY v.version_number DESC LIMIT 1
  ) current_version ON true
`

const overdue = "r.status = 'open' AND r.due_date < (now() AT TIME ZONE 'Europe/Istanbul')::date"
const columns = `
  r.id, r.customer_id AS "customerId", r.facility_id AS "facilityId", r.period_id AS "periodId",
  c.name AS customer, c."archivedAt" IS NOT NULL AS archived, f.name AS facility, p.name AS period,
  r.due_date::text AS "dueDate", r.status,
  ${overdue} AS overdue,
  counts.accepted, counts.total AS "itemCount"
`
const requestQuery = `
  FROM requests r JOIN visible c ON c.id = r.customer_id
  JOIN facilities f ON (f.workspace_id,f.id) = (r.workspace_id,r.facility_id)
  JOIN reporting_periods p ON (p.workspace_id,p.id) = (r.workspace_id,r.period_id)
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS total, count(*) FILTER (WHERE review_status = 'accepted')::int AS accepted
    FROM document_items d ${latestReview} WHERE (d.workspace_id,d.request_id) = (r.workspace_id,r.id)
  ) counts
  WHERE r.workspace_id = $2
`
const actorArgs = (actor: Actor) => [actor.user_id, actor.workspace_id]

export async function requestList(db: Database, actor: Actor, filter: RequestListFilter) {
  const order = filter.sort === 'due-asc' ? '"dueDate" ASC, id' : '"dueDate" DESC, id'
  const { rows } = await db.query(`
    WITH visible AS (${visibleCustomers}),
    matched AS (SELECT ${columns} ${requestQuery}
      AND ($3::uuid IS NULL OR r.customer_id = $3)
      AND ($4::uuid IS NULL OR r.period_id = $4)
      AND ($5::text IS NULL OR r.status = $5)
      AND (NOT $7::boolean OR (${overdue}))),
    page AS (SELECT * FROM matched ORDER BY ${order} LIMIT 25 OFFSET $6)
    SELECT (SELECT count(*)::int FROM matched) AS total,
           coalesce((SELECT json_agg(page ORDER BY ${order}) FROM page), '[]') AS requests
  `, [...actorArgs(actor), filter.customer ?? null, filter.period ?? null, filter.status ?? null,
    ((filter.page ?? 1) - 1) * 25, filter.overdue === 'true'])
  return rows[0]
}
export async function requestOptions(db: Database, actor: Actor) {
  const { rows } = await db.query(`
    WITH visible AS (${visibleCustomers})
    SELECT
      coalesce((SELECT json_agg(c ORDER BY name, id) FROM visible c), '[]') AS customers,
      coalesce((SELECT json_agg(f ORDER BY name, id) FROM (
        SELECT f.id, f.customer_id AS "customerId", f.name,
          coalesce((SELECT json_agg(json_build_object('id', p.id, 'name', p.name) ORDER BY p.name, p.id)
            FROM facility_products p WHERE (p.workspace_id,p.facility_id) = (f.workspace_id,f.id)), '[]') AS products
        FROM facilities f JOIN visible c ON c.id = f.customer_id WHERE f.workspace_id = $2
      ) f), '[]') AS facilities,
      coalesce((SELECT json_agg(json_build_object('id', p.id, 'name', p.name) ORDER BY p.name, p.id)
        FROM reporting_periods p WHERE p.workspace_id = $2
        AND EXISTS (SELECT 1 FROM memberships WHERE workspace_id = $2 AND user_id = $1)), '[]') AS periods
  `, actorArgs(actor))
  return rows[0]
}
export async function requestDetail(db: Database, actor: Actor, id: string) {
  const { rows } = await db.query(`
    WITH visible AS (${visibleCustomers})
    SELECT ${columns},
      coalesce((SELECT json_agg(u ORDER BY u.time DESC,u.id) FROM (
        SELECT a.id,a.action,a.actor_kind AS "actorKind",member.email AS actor,a.created_at AS time,a.details->>'reason' AS reason,
          coalesce(p.title,v.file_name) AS record
        FROM audit_events a LEFT JOIN users member ON member.id=a.actor_user_id
        LEFT JOIN delivery_packages p ON (p.workspace_id,p.id)=(a.workspace_id,a.package_id)
        LEFT JOIN file_versions v
          ON (v.workspace_id,v.request_id,v.item_id,v.id)=(a.workspace_id,a.request_id,a.item_id,a.version_id)
        WHERE (a.workspace_id,a.request_id)=(r.workspace_id,r.id)
        ORDER BY a.created_at DESC,a.id LIMIT 100
      ) u),'[]') AS history,
      coalesce((SELECT json_agg(i ORDER BY i.created_at, i.id) FROM (
        SELECT d.id,d.name,d.product_id AS "productId", d.scope, d.created_at, review_status AS status, revision_reason AS reason,
          coalesce((SELECT json_agg(json_build_object('id',v.id,'number',v.version_number,'name',v.file_name,
            'size',v.size_bytes,'createdAt',v.created_at,'status',v.review_status,'reason',v.revision_reason)
            ORDER BY v.version_number DESC) FROM file_versions v
            WHERE (v.workspace_id,v.request_id,v.item_id) = (d.workspace_id,d.request_id,d.id)), '[]') AS versions
        FROM document_items d ${latestReview} WHERE (d.workspace_id,d.request_id) = (r.workspace_id,r.id)
      ) i), '[]') AS items,
      coalesce((SELECT json_agg(i ORDER BY i."createdAt" DESC, i.id) FROM (
        SELECT i.id, i.email, i.created_at AS "createdAt", i.expires_at AS "expiresAt", i.revoked_at AS "revokedAt",
          i.revoked_at IS NULL AND i.expires_at > now() AS active,
          (SELECT j.status FROM mail_jobs j WHERE (j.workspace_id,j.invitation_id) = (i.workspace_id,i.id)
            AND j.kind = 'invitation') AS "mailStatus"
        FROM invitations i WHERE (i.workspace_id,i.request_id) = (r.workspace_id,r.id) AND i.kind = 'producer'
      ) i), '[]') AS invitations
    ${requestQuery} AND r.id = $3
  `, [...actorArgs(actor), id])
  if (!rows[0]) throw missingRequest()
  return rows[0]
}

export async function lockRequest(db: pg.PoolClient, actor: Actor, id: string) {
  const { rows } = await db.query<{ status: string; customer_id: string; facility_id: string; archived_at: Date | null }>(`
    WITH visible AS (${visibleCustomers})
    SELECT r.status, r.customer_id, r.facility_id, c.archived_at FROM requests r
    JOIN customers c ON (c.workspace_id,c.id) = (r.workspace_id,r.customer_id)
    JOIN visible v ON v.id = c.id WHERE r.workspace_id = $2 AND r.id = $3 FOR UPDATE OF r,c
  `, [...actorArgs(actor), id])
  if (!rows[0]) throw missingRequest()
  if (rows[0].archived_at) throw conflict('Arşivlenmiş müşterinin talepleri salt okunurdur.')
  return rows[0]
}

export async function audit(db: Database, actor: Actor, requestId: string, customerId: string, action: string) {
  await db.query(`
    INSERT INTO audit_events (workspace_id,actor_kind,actor_user_id,request_id,customer_id,action)
    VALUES ($1,'membership',$2,$3,$4,$5)
  `, [actor.workspace_id,actor.user_id,requestId,customerId,action])
}

async function replaceItems(db: Database, actor: Actor, requestId: string, facility: string, items: ItemInput[]) {
  try {
    await db.query('DELETE FROM document_items WHERE workspace_id = $1 AND request_id = $2', [actor.workspace_id,requestId])
    await db.query(`
      INSERT INTO document_items (workspace_id,request_id,facility_id,scope,product_id,name)
      SELECT $1,$2,$3,CASE WHEN item."productId" IS NULL THEN 'facility' ELSE 'product' END,item."productId",btrim(item.name)
      FROM jsonb_to_recordset($4::jsonb) AS item(name text,"productId" uuid)
    `, [actor.workspace_id,requestId,facility,JSON.stringify(items)])
  } catch (error) {
    if ((error as { code?: string }).code === '23503') throw invalid('Ürün seçilen tesise ait olmalıdır.')
    throw error
  }
}

export function createDraft(pool: pg.Pool, actor: Actor, input: RequestInput) {
  return transaction(pool, async db => {
    const { rows } = await db.query<{ id: string; archived_at: Date | null }>(`
      WITH visible AS (${visibleCustomers})
      SELECT c.id,c.archived_at FROM customers c JOIN visible v ON v.id = c.id
      WHERE c.workspace_id = $2 AND c.id = $3 FOR UPDATE OF c
    `, [...actorArgs(actor),input.customerId])
    if (!rows[0]) throw missingRequest()
    if (rows[0].archived_at) throw conflict('Arşivlenmiş müşteri için taslak açılamaz.')
    let requestId: string
    try {
      const inserted = await db.query<{ id: string }>(`
        INSERT INTO requests (workspace_id,customer_id,facility_id,period_id,due_date)
        VALUES ($1,$2,$3,$4,$5) RETURNING id
      `, [actor.workspace_id,input.customerId,input.facilityId,input.periodId,input.dueDate])
      requestId = inserted.rows[0].id
    } catch (error) {
      if (['23503','22007','22008'].includes((error as { code: string }).code)) throw invalid('Tesis, dönem veya son tarih geçersiz.')
      throw error
    }
    await replaceItems(db, actor, requestId, input.facilityId, input.items)
    await audit(db, actor, requestId, input.customerId, 'request.created')
    return { id: requestId }
  })
}
export function editDraft(pool: pg.Pool, actor: Actor, requestId: string, items: ItemInput[]) {
  return transaction(pool, async db => {
    const request = await lockRequest(db, actor, requestId)
    if (request.status !== 'draft') throw conflict('Açılmış talebin belge kalemleri değiştirilemez.')
    await replaceItems(db, actor, requestId, request.facility_id, items)
    await db.query('UPDATE requests SET updated_at = now() WHERE workspace_id = $1 AND id = $2', [actor.workspace_id,requestId])
    await audit(db, actor, requestId, request.customer_id, 'request.items_updated')
  })
}
