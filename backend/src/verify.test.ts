import { changeCustomer,setPlan } from './capacity.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import pg from 'pg'
import { createApp } from './app.js'
import { readConfig } from './config.js'
import { migrate, seed } from './database.js'
import { verifyInternalAccess } from './auth-check.js'
import { verifyProducerRequests } from './request-check.js'
import { verifyFileTransfers } from './file-check.js'
import { verifyDelivery } from './delivery-check.js'
import { verifyDashboard } from './dashboard-check.js'

const base = 'postgresql://example:synthetic-password@127.0.0.1:1/unavailable'

test('configuration rejects invalid values without echoing secrets', () => {
  assert.throws(() => readConfig({}), /DATABASE_URL/)
  assert.throws(() => readConfig({ DATABASE_URL: 'https://example:synthetic-password@localhost/db' }), error =>
    error instanceof Error && error.message.includes('DATABASE_URL') && !error.message.includes('synthetic-password'))
  assert.throws(() => readConfig({ DATABASE_URL: base, API_PORT: '65536' }), /API_PORT/)
  assert.throws(() => readConfig({ DATABASE_URL: base, NODE_ENV: 'staging' }), /NODE_ENV/)
})

test('health is independent of PostgreSQL and readiness fails with sanitized JSON', async t => {
  const app = createApp(readConfig({ DATABASE_URL: base, NODE_ENV: 'test' }))
  t.after(() => app.close())
  const health = await app.inject('/health')
  assert.equal(health.statusCode, 200)
  assert.deepEqual(health.json(), { status: 'ok' })
  const notReady = await app.inject('/ready')
  assert.equal(notReady.statusCode, 503)
  assert.deepEqual(notReady.json(), {
    error: { code: 'database_unavailable', message: 'Hizmet hazır değil.' },
    requestId: notReady.headers['x-request-id'],
  })
  assert.match(String(notReady.headers['x-request-id']), /^[0-9a-f-]{36}$/)
  const missing = await app.inject('/requests')
  assert.equal(missing.statusCode, 404)
  assert.equal(missing.json().error.code, 'not_found')
})

const testDatabaseUrl = process.env.TEST_DATABASE_URL
test('isolated PostgreSQL migration, seed, integrity and HTTP readiness', {
  skip: testDatabaseUrl ? false : 'TEST_DATABASE_URL tanımlayın.',
}, async t => {
  if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL eksik.')
  const url = new URL(testDatabaseUrl)
  const database = 'dosyahat_test_' + randomUUID().replaceAll('-', '')
  const admin = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 3000 })
  let created = false
  let client: pg.Client | undefined
  try {
    await admin.connect()
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`)
    created = true
    url.pathname = '/' + database
    await migrate(url.href)
    await migrate(url.href)

    client = new pg.Client({ connectionString: url.href })
    await client.connect()
    const db = client
    await seed(db)
    const counts = async () => (await db.query(`
      SELECT (SELECT count(*) FROM workspaces) AS workspaces,
             (SELECT count(*) FROM requests) AS requests,
             (SELECT count(*) FROM file_versions) AS versions,
             (SELECT count(*) FROM package_items) AS files,
             (SELECT count(*) FROM invitations) AS invitations
    `)).rows[0]
    const before = await counts()
    assert.deepEqual(before, { workspaces: '2', requests: '1', versions: '5', files: '2', invitations: '2' })
    const preserved = await db.query("INSERT INTO workspaces (name) VALUES ('Existing record') RETURNING id")
    await seed(db)
    assert.deepEqual(await counts(), { ...before, workspaces: '3' })
    assert.equal((await db.query('SELECT name FROM workspaces WHERE id = $1', [preserved.rows[0].id])).rows[0].name, 'Existing record')

    const key = (name: string) => `md5('pilot:${name}')::uuid`
    const ws = key('workspace')
    const req = key('request')
    const facility = key('facility')
    const summary = key('summary')
    const packet = key('package')
    const rejected = async (sql: string, code: string) => {
      await assert.rejects(db.query(sql), (error: unknown) => error instanceof pg.DatabaseError && error.code === code)
    }

    await t.test('request facility must belong to the workspace and customer', async () => {
      for (const invalid of ['other-facility', 'archived-facility']) {
        await rejected(`
          INSERT INTO requests (workspace_id, customer_id, facility_id, period_id, due_date)
          VALUES (${ws}, ${key('customer')}, ${key(invalid)}, ${key('period')}, DATE '2026-12-04')
        `, '23503')
      }
    })
    await t.test('item product must belong to the request facility', async () => {
      await db.query(`
        INSERT INTO facility_products (workspace_id, facility_id, id, name)
        VALUES (${ws}, ${key('archived-facility')}, ${key('foreign-product')}, 'Isolation fixture')
      `)
      await rejected(`
        INSERT INTO document_items (workspace_id, request_id, facility_id, product_id, scope, name)
        VALUES (${ws}, ${req}, ${facility}, ${key('foreign-product')}, 'product', 'Invalid fixture')
      `, '23503')
    })
    await t.test('version number is unique within its item', async () => {
      await rejected(`
        INSERT INTO file_versions (workspace_id, request_id, item_id, version_number, object_key,
          file_name, content_type, size_bytes, content_sha256)
        VALUES (${ws}, ${req}, ${summary}, 3, 'synthetic/duplicate', 'duplicate.csv', 'text/csv', 2, repeat('a', 64))
      `, '23505')
    })
    await t.test('published package keeps v2 and cannot reference a different request', async () => {
      const result = await db.query(`
        SELECT v.version_number AS packaged_version, latest.version_number AS current_version,
               latest.review_status, r.status, p.published_at < latest.created_at AS published_before_v3
        FROM package_items i
        JOIN delivery_packages p ON (p.workspace_id, p.id) = (i.workspace_id, i.package_id)
        JOIN requests r ON (r.workspace_id, r.id) = (i.workspace_id, i.request_id)
        JOIN file_versions v ON (v.workspace_id, v.request_id, v.item_id, v.id)
          = (i.workspace_id, i.request_id, i.item_id, i.version_id)
        JOIN LATERAL (
          SELECT version_number, review_status, created_at FROM file_versions x
          WHERE (x.workspace_id, x.request_id, x.item_id) = (i.workspace_id, i.request_id, i.item_id)
          ORDER BY version_number DESC LIMIT 1
        ) latest ON true
        WHERE i.workspace_id = ${ws} AND i.package_id = ${packet} AND i.item_id = ${summary}
      `)
      assert.deepEqual(result.rows, [{
        packaged_version: 2, current_version: 3, review_status: 'in_review', status: 'open', published_before_v3: true,
      }])

      const secondRequest = key('second-request')
      const otherItem = key('second-item')
      const otherVersion = key('second-version')
      await db.query(`
        INSERT INTO requests (workspace_id, id, customer_id, facility_id, period_id, due_date)
        VALUES (${ws}, ${secondRequest}, ${key('customer')}, ${facility}, ${key('period')}, DATE '2026-12-04');
        INSERT INTO document_items (workspace_id, request_id, id, facility_id, scope, name)
        VALUES (${ws}, ${secondRequest}, ${otherItem}, ${facility}, 'facility', 'Isolation fixture');
        INSERT INTO file_versions (workspace_id, request_id, item_id, id, version_number, object_key,
          file_name, content_type, size_bytes, content_sha256)
        VALUES (${ws}, ${secondRequest}, ${otherItem}, ${otherVersion}, 1,
          'synthetic/other-request', 'test.csv', 'text/csv', 2, repeat('a', 64));
      `)
      for (const requestKey of [req, secondRequest]) {
        await rejected(`
          INSERT INTO package_items (workspace_id, package_id, request_id, item_id, version_id, display_name, position)
          VALUES (${ws}, ${packet}, ${requestKey}, ${otherItem}, ${otherVersion}, 'Invalid fixture', 3)
        `, '23503')
      }
      await rejected(`DELETE FROM file_versions WHERE workspace_id = ${ws} AND request_id = ${req}
        AND item_id = ${summary} AND version_number = 2`, '23503')
    })
    await t.test('invitation requires exactly one matching target', async () => {
      for (const [request, delivery] of [[req, packet], ['NULL', 'NULL'], ['NULL', packet]]) {
        await rejected(`
          INSERT INTO invitations (workspace_id, kind, request_id, package_id, email, token_digest, expires_at)
          VALUES (${ws}, 'producer', ${request}, ${delivery}, 'fixture@example.invalid', repeat('b', 64), now() + interval '1 day')
        `, '23514')
      }
    })
    await t.test('live HTTP serves health and readiness against seeded DB', async () => {
      const app = createApp(readConfig({ DATABASE_URL: url.href, NODE_ENV: 'test' }))
      try {
        const origin = await app.listen({ host: '127.0.0.1', port: 0 })
        for (const [path, status] of [['/health', 'ok'], ['/ready', 'ready']]) {
          const response = await fetch(origin + path)
          assert.equal(response.status, 200)
          assert.deepEqual(await response.json(), { status })
        }
      } finally {
        await app.close()
      }
    })
    await verifyInternalAccess(t, db, url.href)
    await verifyProducerRequests(t, db, url.href)
    await verifyFileTransfers(t, db, url.href)
    await verifyDelivery(t, db, url.href)
    await verifyDashboard(t, db, url.href)
    await t.test('capacity serializes create and activation, preserves over-limit accounts and audits actual changes',async()=>{
      const pool = new pg.Pool({connectionString:url.href})
      try {
        const w = (await db.query("INSERT INTO workspaces(name) VALUES ('Capacity') RETURNING id")).rows[0].id
        const u = (await db.query("INSERT INTO memberships SELECT $1,id,'admin',now() FROM users LIMIT 1 RETURNING user_id",[w])).rows[0].user_id
        const actor = {workspace_id:w,user_id:u}
        const create = () => changeCustomer(pool,actor,'create','Metal')
        const plan = (n:string) => setPlan(pool,w,'Pilot',n,'operator-1')
        await assert.rejects(create(),{code:'missing_plan'})
        for (const limit of ['0','-1','2.5','2147483648']) await assert.rejects(plan(limit))
        await Promise.all([plan('2'),plan('2')])
        const first = await create()
        const second = await create()
        await plan('1')
        await assert.rejects(create(),{code:'capacity_full'})
        await changeCustomer(pool,actor,'archive',first.id)
        const activate = () => changeCustomer(pool,actor,'activate',first.id)
        await assert.rejects(activate(),{code:'capacity_full'})
        await changeCustomer(pool,actor,'archive',second.id)
        const race = await Promise.allSettled([create(),activate()])
        assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
        assert.equal(race.find(r=>r.status==='rejected')?.reason.code,'capacity_full')
        const events = await db.query("SELECT details,operator_ref FROM audit_events WHERE workspace_id=$1 AND actor_kind='operator' ORDER BY created_at",[w])
        assert.equal(events.rowCount,2)
        assert.deepEqual(events.rows[1],{details:{previous:{plan:'Pilot',capacity:2},next:{plan:'Pilot',capacity:1}},operator_ref:'operator-1'})
      } finally { await pool.end() }
    })
  } finally {
    try {
      await client?.end()
      if (created) await admin.query(`DROP DATABASE "${database}"`)
    } finally {
      await admin.end()
    }
  }
})
