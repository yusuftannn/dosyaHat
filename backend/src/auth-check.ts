import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import type { TestContext } from 'node:test'
import { promisify } from 'node:util'
import type pg from 'pg'
import { createApp } from './app.js'
import { readConfig } from './config.js'

const run = promisify(execFile)
const key = (label: string) => {
  const hex = createHash('md5').update('pilot:' + label).digest('hex')
  return hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5')
}

export async function verifyInternalAccess(t: TestContext, db: pg.Client, databaseUrl: string) {
  const environment = { ...process.env, DATABASE_URL: databaseUrl, NODE_ENV: 'test' }
  const config = readConfig(environment)
  const password = randomBytes(24).toString('hex')
  const consultant = 'danisman@example.invalid'
  const admin = 'yonetici@example.invalid'
  async function prepare(email: string, workspace: string, role: string, secret?: string, customer?: string) {
    const env = { ...environment, DOSYAHAT_ACCOUNT_PASSWORD: secret ?? '' }
    const args = ['backend/dist/account-cli.js', email, workspace, role]
    if (customer) args.push(customer)
    return run(process.execPath, args, { env })
  }
  const a = key('workspace')
  const b = key('other-workspace')
  const assigned = key('customer')
  const unassigned = key('archived')
  const other = key('other-customer')

  await t.test('operator prepares normalized accounts idempotently and preserves passwords', async () => {
    await prepare(' DANISMAN@EXAMPLE.INVALID ', a, 'consultant', password, assigned)
    await prepare(consultant, b, 'admin', randomBytes(24).toString('hex'))
    await prepare(consultant, a, 'consultant', undefined, assigned)
    await prepare(admin, a, 'admin', password)
    const { rows } = await db.query(`
      SELECT u.password_hash, (SELECT count(*)::int FROM memberships WHERE user_id = u.id) AS memberships,
        (SELECT count(*)::int FROM customer_assignments WHERE user_id = u.id) AS assignments
      FROM users u WHERE lower(btrim(email)) = $1
    `, [consultant])
    assert.equal(rows.length, 1)
    assert.match(rows[0].password_hash, /^\$argon2id\$/)
    assert.equal(rows[0].memberships, 2)
    assert.equal(rows[0].assignments, 1)
  })

  const app = createApp(config)
  try {
    const base = await app.listen({ host: '127.0.0.1', port: 0 }) + '/api'
    function call(path: string, options: { method?: string; cookie?: string; body?: object; origin?: string; ip?: string } = {}) {
      const headers = new Headers({ Origin: options.origin ?? config.origin })
      if (options.cookie) headers.set('Cookie', options.cookie)
      if (options.body) headers.set('Content-Type', 'application/json')
      if (options.ip) headers.set('X-Forwarded-For', options.ip)
      return fetch(base + path, { method: options.method, headers, body: options.body && JSON.stringify(options.body) })
    }
    const login = (email: string, secret: string, origin?: string, ip?: string) =>
      call('/session/login', { method: 'POST', body: { email, password: secret }, origin, ip })
    const select = (cookie: string, workspaceId: string, origin?: string) =>
      call('/session/workspace', { method: 'PUT', cookie, body: { workspaceId }, origin })
    const session = (cookie: string) => call('/session', { cookie })
    const customers = (cookie: string, suffix = '') => call('/customers' + suffix, { cookie })
    const cookieFrom = (response: Response) => (response.headers.get('set-cookie') ?? '').split(';')[0]
    let consultantCookie = ''

    await t.test('wrong credentials and missing account share a response and rate limiting survives spoofed IP headers', async () => {
      const wrong = await login(consultant, '246810')
      const missing = await login('missing@example.invalid', '246810')
      assert.equal(wrong.status, 401)
      assert.equal(missing.status, 401)
      assert.deepEqual((await wrong.json()).error, (await missing.json()).error)
      for (let attempt = 0; attempt < 5; attempt++) {
        const response = await login('limited@example.invalid', '246810', undefined, '198.51.100.' + attempt)
        assert.equal(response.status, 401)
      }
      assert.equal((await login('LIMITED@example.invalid', '246810', undefined, '198.51.100.20')).status, 429)
    })
    await t.test('origin, login, HttpOnly cookie and workspace selection', async () => {
      assert.equal((await login(consultant, password, 'https://wrong.invalid')).status, 403)
      const loggedIn = await login('DANISMAN@example.invalid', password)
      assert.equal(loggedIn.status, 204)
      const header = loggedIn.headers.get('set-cookie') ?? ''
      assert.match(header, /HttpOnly/i)
      assert.match(header, /SameSite=Lax/i)
      assert.match(header, /Path=\/api/i)
      assert.doesNotMatch(header, /;\s*Secure\b/i)
      consultantCookie = cookieFrom(loggedIn)
      const raw = consultantCookie.split('=')[1]
      const stored = await db.query('SELECT token_digest FROM internal_sessions')
      assert(stored.rows.some(row => row.token_digest === createHash('sha256').update(raw).digest('hex')))
      assert(!stored.rows.some(row => row.token_digest === raw))
      const view = await (await session(consultantCookie)).json()
      assert.equal(view.activeWorkspace, null)
      assert.equal((await (await call('/workspaces', { cookie: consultantCookie })).json()).workspaces.length, 2)
      assert.equal((await customers(consultantCookie)).status, 409)
      assert.equal((await select(consultantCookie, a, 'https://wrong.invalid')).status, 403)
      assert.equal((await select(consultantCookie, a)).status, 200)
    })
    await t.test('HTTPS origin sets a Secure session cookie', async () => {
      const httpsOrigin = 'https://panel.example.invalid'
      const secureApp = createApp(readConfig({ ...environment, APP_ORIGIN: httpsOrigin }))
      try {
        const result = await secureApp.inject({
          method: 'POST', url: '/api/session/login', headers: { origin: httpsOrigin },
          payload: { email: admin, password },
        })
        assert.equal(result.statusCode, 204)
        assert.match(String(result.headers['set-cookie']), /;\s*Secure\b/i)
      } finally {
        await secureApp.close()
      }
    })
    await t.test('customer list, search, total and details apply the same scope', async () => {
      const result = await (await customers(consultantCookie)).json()
      assert.equal(result.total, 1)
      assert.deepEqual(result.customers.map((entry: { id: string }) => entry.id), [assigned])
      assert.equal((await (await customers(consultantCookie, '?search=Sentetik')).json()).total, 0)
      assert.equal((await customers(consultantCookie, '/' + assigned)).status, 200)
      const notVisible = await customers(consultantCookie, '/' + other)
      assert.equal(notVisible.status, 404)
      for (const id of [unassigned, key('missing')]) {
        const response = await customers(consultantCookie, '/' + id)
        assert.equal(response.status, 404)
        assert.deepEqual((await response.json()).error, { code: 'customer_not_found', message: 'Müşteri bulunamadı.' })
      }
      const adminCookie = cookieFrom(await login(admin, password))
      assert.equal((await (await session(adminCookie)).json()).activeWorkspace.id, a)
      const portfolio = await (await customers(adminCookie)).json()
      assert.equal(portfolio.total,2)
      assert.equal(portfolio.subscription.used,1)
      assert.equal((await (await customers(consultantCookie)).json()).subscription,null)
      assert.equal((await call('/customers',{method:'POST',cookie:consultantCookie,body:{name:'Denied'}})).status,403)
      assert.equal((await call('/subscription',{method:'PUT',cookie:adminCookie,body:{plan:'Other'}})).status,404)
      assert.deepEqual((await (await customers(adminCookie)).json()).subscription,portfolio.subscription)
      assert.equal((await customers(adminCookie, '/' + unassigned)).status, 200)
      assert.equal((await customers(adminCookie, '/' + other)).status, 404)
    })
    await t.test('denied workspace leaves selection intact and removed assignments and memberships take effect', async () => {
      assert.equal((await select(consultantCookie, key('not-member'))).status, 404)
      assert.equal((await (await session(consultantCookie)).json()).activeWorkspace.id, a)
      await db.query('DELETE FROM customer_assignments WHERE workspace_id = $1 AND customer_id = $2', [a, assigned])
      assert.equal((await (await customers(consultantCookie)).json()).total, 0)
      assert.equal((await customers(consultantCookie, '/' + assigned)).status, 404)
      assert.equal((await select(consultantCookie, b)).status, 200)
      const result = await (await customers(consultantCookie)).json()
      assert.equal(result.total, 1)
      assert.equal(result.customers[0].id, other)
      assert.equal((await customers(consultantCookie, '/' + assigned)).status, 404)
      await db.query('DELETE FROM memberships WHERE workspace_id = $1 AND user_id = $2', [b, key('consultant')])
      assert.equal((await (await session(consultantCookie)).json()).activeWorkspace, null)
      assert.equal((await customers(consultantCookie)).status, 409)
      assert.equal((await customers(consultantCookie, '/' + other)).status, 404)
    })
    await t.test('logout revokes the session and both expiry limits are enforced', async () => {
      const logout = await call('/session/logout', { method: 'POST', cookie: consultantCookie })
      assert.equal(logout.status, 204)
      assert.match(logout.headers.get('set-cookie') ?? '', /dosyahat_session=;/)
      assert.equal((await session(consultantCookie)).status, 401)
      for (const field of ['last_used_at', 'expires_at']) {
        const active = cookieFrom(await login(consultant, password))
        const token = createHash('sha256').update(active.split('=')[1]).digest('hex')
        await db.query(`UPDATE internal_sessions SET ${field} = now() - interval '3 hours' WHERE token_digest = $1`, [token])
        assert.equal((await session(active)).status, 401)
        assert.equal((await customers(active)).status, 401)
      }
    })
    await t.test('distinct account names are capped by the connection IP', async () => {
      await db.query('DELETE FROM login_attempts')
      for (let attempt = 0; attempt < 30; attempt++) {
        const response = await login('ip-test-' + attempt + '@example.invalid', '246810', undefined, '203.0.113.' + attempt)
        assert.equal(response.status, 401)
      }
      assert.equal((await login('ip-final@example.invalid', '246810', undefined, '203.0.113.99')).status, 429)
    })
  } finally {
    await app.close()
  }
}
