import type pg from 'pg'
import { visibleCustomers } from './portfolio.js'
import type { RequestMetric } from '../../shared/request-metrics.js'

export type Actor = { user_id: string; workspace_id: string }
export type Database = pg.Pool | pg.PoolClient
export type ItemInput = { name: string; productId?: string | null }
export type RequestInput = { customerId: string; facilityId: string; periodId: string; dueDate: string; items: ItemInput[] }
export type RequestListFilter = {
  customer?: string; period?: string; status?: string; page?: number
  overdue?: 'true'; sort?: 'due-asc' | 'due-desc'
  metric?: RequestMetric
}
export type RequestFilters = Pick<RequestListFilter,'customer'|'period'>
const localDay = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Istanbul',year:'numeric',month:'2-digit',day:'2-digit'})
export const istanbulRequestDay = (now = new Date()) => localDay.format(now)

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
    SELECT id, review_status, revision_reason FROM file_versions v
    WHERE (v.workspace_id,v.request_id,v.item_id) = (d.workspace_id,d.request_id,d.id)
    ORDER BY v.version_number DESC LIMIT 1
  ) current_version ON true
`

const overdue = "r.status = 'open' AND r.due_date < $3::date"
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
    SELECT count(*)::int AS total, count(*) FILTER (WHERE review_status = 'accepted')::int AS accepted,
           coalesce(bool_or(review_status = 'in_review'),false) AS waiting
    FROM document_items d ${latestReview} WHERE (d.workspace_id,d.request_id) = (r.workspace_id,r.id)
  ) counts
  WHERE r.workspace_id = $2
`
const actorArgs = (actor: Actor) => [actor.user_id, actor.workspace_id]

const filteredRequests = `
  SELECT ${columns},
    r.status = 'open' AND counts.waiting AS "pendingReview",
    CASE WHEN r.status = 'completed' AND counts.total > 0 AND counts.total = counts.accepted
      THEN EXISTS (
        SELECT 1 FROM document_items d ${latestReview}
        WHERE (d.workspace_id,d.request_id) = (r.workspace_id,r.id) AND NOT EXISTS (
          SELECT 1 FROM package_items selection JOIN delivery_packages package
            ON (package.workspace_id,package.request_id,package.id) =
               (selection.workspace_id,selection.request_id,selection.package_id)
          WHERE (selection.workspace_id,selection.request_id,selection.item_id,selection.version_id) =
                (d.workspace_id,d.request_id,d.id,current_version.id)
            AND package.published_at IS NOT NULL
        )
      ) ELSE false END AS "readyForDelivery"
  ${requestQuery}
  AND ($4::uuid IS NULL OR r.customer_id = $4)
  AND ($5::uuid IS NULL OR r.period_id = $5)
`
const activeMetricScope = 'NOT archived'
const filterArgs = (actor: Actor,day: string,filter: RequestFilters) =>
  [...actorArgs(actor),day,filter.customer ?? null,filter.period ?? null]

export async function requestList(db: Database, actor: Actor, filter: RequestListFilter,day = istanbulRequestDay()) {
  const order = filter.sort === 'due-asc' ? '"dueDate" ASC, id' : '"dueDate" DESC, id'
  const { rows } = await db.query(`
    WITH visible AS (${visibleCustomers}),
    scoped AS (${filteredRequests}),
    matched AS (SELECT * FROM scoped WHERE ($9::text IS NULL OR ${activeMetricScope})
      AND ($6::text IS NULL OR status = $6)
      AND (NOT $8::boolean OR overdue)
      AND CASE $9::text WHEN 'overdue' THEN overdue WHEN 'review' THEN "pendingReview"
        WHEN 'delivery' THEN "readyForDelivery" ELSE true END),
    page AS (SELECT * FROM matched ORDER BY ${order} LIMIT 25 OFFSET $7)
    SELECT (SELECT count(*)::int FROM matched) AS total,
           coalesce((SELECT json_agg(page ORDER BY ${order}) FROM page), '[]') AS requests
  `, [...filterArgs(actor,day,filter),filter.status ?? null,((filter.page ?? 1) - 1) * 25,
    filter.overdue === 'true',filter.metric ?? null])
  return rows[0]
}

export async function requestDashboard(db: Database,actor: Actor,filter: RequestFilters,day = istanbulRequestDay()) {
  const { rows:[dashboard] } = await db.query(`
    WITH visible AS (${visibleCustomers}),
    scoped AS (${filteredRequests}),
    active AS (SELECT * FROM scoped WHERE ${activeMetricScope}),
    work AS (SELECT * FROM active WHERE overdue OR "pendingReview" ORDER BY "dueDate",id LIMIT 5)
    SELECT json_build_object('overdue',count(*) FILTER (WHERE overdue)::int,
      'review',count(*) FILTER (WHERE "pendingReview")::int,
      'delivery',count(*) FILTER (WHERE "readyForDelivery")::int) AS counts,
      coalesce((SELECT json_agg(work ORDER BY "dueDate",id) FROM work),'[]') AS work,
      coalesce((SELECT json_agg(json_build_object('id',c.id,'name',c.name) ORDER BY c.name,c.id)
        FROM visible c WHERE c."archivedAt" IS NULL),'[]') AS customers,
      coalesce((SELECT json_agg(json_build_object('id',p.id,'name',p.name) ORDER BY p.name,p.id)
        FROM reporting_periods p WHERE p.workspace_id = $2 AND EXISTS (
          SELECT 1 FROM requests r JOIN visible c ON c.id = r.customer_id
          WHERE (r.workspace_id,r.period_id) = (p.workspace_id,p.id) AND c."archivedAt" IS NULL
        )),'[]') AS periods
    FROM active
  `,filterArgs(actor,day,filter))
  return dashboard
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
export async function requestDetail(db: Database, actor: Actor, id: string,day = istanbulRequestDay()) {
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
    ${requestQuery} AND r.id = $4
  `, [...actorArgs(actor),day,id])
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
