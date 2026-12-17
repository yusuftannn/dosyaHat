import type pg from 'pg'

// Apply membership and assignment visibility before filtering or counting rows.
export const visibleCustomers = `
  SELECT c.id, c.name, c.archived_at AS "archivedAt"
  FROM customers c
  JOIN memberships m ON m.workspace_id = c.workspace_id AND m.user_id = $1
  WHERE c.workspace_id = $2 AND (
    m.role = 'admin' OR EXISTS (
      SELECT 1 FROM customer_assignments a
      WHERE (a.workspace_id, a.customer_id, a.user_id) = (c.workspace_id, c.id, m.user_id)
    )
  )
`

export async function listCustomers(pool: pg.Pool, user: string, workspace: string, search: string, offset: number) {
  const { rows } = await pool.query(`
    WITH visible AS (${visibleCustomers}),
    matched AS (SELECT * FROM visible WHERE strpos(lower(name), lower($3)) > 0),
    page AS (SELECT * FROM matched ORDER BY name, id LIMIT 25 OFFSET $4)
    SELECT (SELECT count(*)::int FROM matched) AS total,
           (SELECT json_build_object('plan',s.plan,'capacity',s.active_customer_limit,
             'used',(SELECT count(*) FROM visible WHERE "archivedAt" IS NULL),
             'history',(SELECT coalesce(json_agg(h),'[]') FROM (
               SELECT operator_ref,created_at,details FROM audit_events WHERE workspace_id=$2
               AND action='subscription.changed' ORDER BY created_at DESC LIMIT 20) h))
            FROM memberships m LEFT JOIN subscriptions s USING(workspace_id)
            WHERE m.workspace_id=$2 AND m.user_id=$1 AND m.role='admin') AS subscription,
           coalesce((SELECT json_agg(page ORDER BY name, id) FROM page), '[]') AS customers
  `, [user, workspace, search, offset])
  return rows[0]
}

export async function customerDetail(pool: pg.Pool, user: string, workspace: string, id: string) {
  const { rows } = await pool.query(`SELECT * FROM (${visibleCustomers}) visible WHERE id = $3`, [user, workspace, id])
  return rows[0]
}
