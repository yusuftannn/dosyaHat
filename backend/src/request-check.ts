import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import pg from 'pg'
import { createApp } from './app.js'
import { readConfig } from './config.js'
import { hashPassword } from './credentials.js'
import { deliverNext, scheduleReminders, type Mail } from './mail-outbox.js'
import { tokenDigest } from './mail-crypto.js'

const fixture = (name: string) => createHash('md5').update('pilot:' + name).digest('hex')
  .replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5')

export async function verifyProducerRequests(t: TestContext, db: pg.Client, databaseUrl: string) {
  const mailKey = randomBytes(32)
  const config = readConfig({ NODE_ENV:'test',DATABASE_URL:databaseUrl,MAIL_PAYLOAD_KEY:mailKey.toString('hex') })
  const app = createApp(config)
  const pool = new pg.Pool({ connectionString:databaseUrl })
  const password = randomBytes(20).toString('hex')
  const hashed = await hashPassword(password)
  const workspace = fixture('workspace')
  const customer = fixture('customer')
  const facility = fixture('facility')
  const archived = fixture('archived')
  const aPeriod = fixture('period')
  const foreignArea = fixture('other-workspace')
  const foreignPeriod = randomUUID()
  const foreignProduct = randomUUID()
  const producerEmail = 'step5-producer@example.invalid'
  const draftInput = { customerId:customer,facilityId:facility,periodId:aPeriod,dueDate:'2099-02-11',
    items:[{ name:'Elektrik tüketimi',productId:null },{ name:'Profil üretimi',productId:fixture('product') }] }
  const mails: Mail[] = []
  const send = async (message: Mail) => { mails.push(message) }
  const advance = () => db.query("UPDATE mail_jobs SET available_at = now() WHERE status = 'queued'")
  async function member(name: string,role: string,assigned = false) {
    const email = name + '@example.invalid'
    const user = randomUUID()
    await db.query('INSERT INTO users (id,email,password_hash) VALUES ($1,$2,$3)',[user,email,hashed])
    await db.query('INSERT INTO memberships (workspace_id,user_id,role) VALUES ($1,$2,$3)',[workspace,user,role])
    if (assigned) await db.query('INSERT INTO customer_assignments (workspace_id,customer_id,user_id) VALUES ($1,$2,$3)',[workspace,customer,user])
    return email
  }
  let request = ''
  let token = ''
  let outerCookie = ''
  try {
    // The preceding suite deliberately exhausts this test server's IP budget.
    await db.query('DELETE FROM login_attempts')
    const url = await app.listen({ host:'127.0.0.1',port:0 }) + '/api'
    const call = (path: string,method = 'GET',body?: object,cookie?: string) => {
      const headers = new Headers({ Origin:config.origin })
      if (body) headers.set('Content-Type','application/json')
      if (cookie) headers.set('Cookie',cookie)
      return fetch(url + path,{ method,headers,body:body ? JSON.stringify(body) : undefined })
    }
    const readCookie = (response: Response) => (response.headers.get('set-cookie') ?? '').split(';')[0]
    async function login(email: string) {
      const response = await call('/session/login','POST',{ email,password })
      assert.equal(response.status,204)
      return readCookie(response)
    }
    const admin = await login(await member('step5-admin','admin'))
    const assigned = await login(await member('step5-consultant','consultant',true))
    const unassigned = await login(await member('step5-unassigned','consultant'))
    const create = (cookie: string,input = draftInput) => call('/requests','POST',input,cookie)
    const open = (id: string,cookie = assigned) => call('/requests/' + id + '/open','POST',{ email:producerEmail },cookie)
    const inviteAction = (id: string,action: string) => call('/requests/' + id + '/invitation/' + action,'POST',
      action === 'renew' ? { email:producerEmail } : undefined,assigned)
    const view = (current: string,cookie?: string) => call('/producer/view','POST',{ token:current },cookie)
    const code = (current: string) => call('/producer/code','POST',{ token:current })
    const verify = (current: string,value: string) => call('/producer/verify','POST',{ token:current,code:value })
    const deliver = () => deliverNext(pool,mailKey,config.origin,send)
    const lastCode = () => {
      assert.equal(mails.at(-1)?.to,producerEmail)
      const value = mails.at(-1)?.text.match(/\b\d{6}\b/)?.[0]
      assert(value)
      return value
    }
    const lastToken = () => {
      assert.equal(mails.at(-1)?.to,producerEmail)
      const value = mails.at(-1)?.text.match(/#([A-Za-z0-9_-]{43})/)?.[1]
      assert(value)
      return value
    }
    const makeOpened = async () => {
      const response = await create(assigned)
      assert.equal(response.status,201)
      const { id } = await response.json()
      assert.equal((await open(id)).status,204)
      return id as string
    }

    await t.test('request options and writes use current customer and workspace authority', async () => {
      await db.query("INSERT INTO reporting_periods (workspace_id,id,name) VALUES ($1,$2,'2099')",[foreignArea,foreignPeriod])
      await db.query("INSERT INTO facility_products (workspace_id,facility_id,id,name) VALUES ($1,$2,$3,'Wrong facility')",
        [workspace,fixture('archived-facility'),foreignProduct])
      assert.equal((await (await call('/request-options','GET',undefined,unassigned)).json()).customers.length,0)
      assert.equal((await (await call('/requests?page=1','GET',undefined,unassigned)).json()).total,0)
      assert.equal((await create(unassigned)).status,404)
      assert.equal((await create(admin,{ ...draftInput,customerId:fixture('other-customer'),facilityId:fixture('other-facility') })).status,404)
      assert.equal((await create(admin,{ ...draftInput,customerId:archived,facilityId:fixture('archived-facility') })).status,409)
      assert.equal((await create(admin,{ ...draftInput,facilityId:fixture('archived-facility') })).status,400)
      assert.equal((await create(admin,{ ...draftInput,periodId:foreignPeriod })).status,400)
      assert.equal((await create(admin,{ ...draftInput,items:[{ name:'Invalid',productId:foreignProduct }] })).status,400)
      const administratorDraft = await create(admin,{ ...draftInput,items:[] })
      assert.equal(administratorDraft.status,201)
      const { id } = await administratorDraft.json()
      assert.equal((await open(id,admin)).status,409)
      assert.equal((await call('/requests/' + id + '/items','PUT',{ items:draftInput.items },admin)).status,204)
      assert.equal((await open(id,admin)).status,204)
      assert.equal((await inviteAction(id,'revoke')).status,204)
      const created = await create(assigned)
      assert.equal(created.status,201)
      request = (await created.json()).id
      assert.equal((await call('/requests/' + request,'GET',undefined,unassigned)).status,404)
      assert.equal((await open(request,unassigned)).status,404)
    })
    await t.test('concurrent open fixes items and commits one invitation, audit and mail job', async () => {
      const responses = await Promise.all([open(request),open(request)])
      assert.deepEqual(responses.map(value => value.status).sort(),[204,409])
      assert.equal((await call('/requests/' + request + '/items','PUT',{ items:[] },assigned)).status,409)
      const result = await db.query(`
        SELECT count(*)::int AS invitations,
          (SELECT count(*)::int FROM audit_events WHERE request_id = $1 AND action = 'request.opened') AS audit,
          (SELECT count(*)::int FROM mail_jobs j JOIN invitations i ON (i.workspace_id,i.id) = (j.workspace_id,j.invitation_id)
            WHERE i.request_id = $1 AND j.kind = 'invitation') AS mail
        FROM invitations WHERE request_id = $1
      `,[request])
      assert.deepEqual(result.rows[0],{ invitations:1,audit:1,mail:1 })
    })
    await t.test('request lists filter overdue rows and sort deadlines in both directions', async () => {
      await db.query("UPDATE requests SET due_date = '2000-01-01' WHERE id = $1",[request])
      try {
        async function list(query: string,cookie = assigned) {
          const response = await call('/requests?' + query,'GET',undefined,cookie)
          assert.equal(response.status,200)
          return await response.json() as { requests:{ id:string; dueDate:string; overdue:boolean }[]; total:number }
        }
        const overdue = await list('overdue=true')
        assert(overdue.requests.some(row => row.id === request))
        assert(overdue.requests.every(row => row.overdue))
        assert.equal((await list('overdue=true&status=draft')).total,0)
        assert.equal((await list('overdue=true',unassigned)).total,0)

        const ascending = await list('sort=due-asc')
        const descending = await list('sort=due-desc')
        assert.equal(ascending.total,descending.total)
        const dates = ascending.requests.map(row => row.dueDate)
        assert(dates.length >= 2 && new Set(dates).size >= 2)
        assert.deepEqual(dates,[...dates].sort())
        const descendingDates = descending.requests.map(row => row.dueDate)
        assert.deepEqual(descendingDates,[...descendingDates].sort().reverse())
        assert.deepEqual(await list(''),descending)
      } finally {
        await db.query('UPDATE requests SET due_date = $1 WHERE id = $2',[draftInput.dueDate,request])
      }
    })
    await t.test('SMTP failure leaves encrypted job pending and recovery sends only eligible jobs', async () => {
      const expiredRequest = await makeOpened()
      await db.query("UPDATE invitations SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day' WHERE request_id = $1",[expiredRequest])
      await deliverNext(pool,mailKey,config.origin,() => { throw Error('fixture SMTP offline') })
      await deliverNext(pool,mailKey,config.origin,() => { throw Error('fixture SMTP offline') })
      await deliverNext(pool,mailKey,config.origin,() => { throw Error('fixture SMTP offline') })
      const pending = await db.query(`
        SELECT j.status,j.attempts,j.payload FROM mail_jobs j JOIN invitations i ON j.invitation_id = i.id WHERE i.request_id = $1
      `,[request])
      assert.equal(pending.rows[0].status,'queued')
      assert.equal(pending.rows[0].attempts,1)
      await advance()
      await deliver()
      assert.equal(mails.length,1)
      token = lastToken()
      assert(!pending.rows[0].payload.includes(token))
      assert.equal((await db.query('SELECT count(*)::int AS n FROM mail_jobs WHERE status = $1 AND payload IS NOT NULL',['sent'])).rows[0].n,0)
      assert.equal((await db.query('SELECT count(*)::int AS n FROM mail_jobs WHERE status = $1',['cancelled'])).rows[0].n,2)
    })
    await t.test('producer verification is single-use, rate-limited and scoped to its invitation', async () => {
      assert.deepEqual(await (await view(token)).json(),{ verified:false })
      assert.equal((await verify(token,'246810')).status,401)
      assert.equal((await code(token)).status,202)
      assert.equal((await code(token)).status,429)
      await deliver()
      const first = lastCode()
      assert.equal((await verify(token,'246810')).status,401)
      await db.query(`
        UPDATE producer_challenges SET expires_at = now() - interval '1 minute',requested_at = now() - interval '2 minutes'
      `)
      assert.equal((await verify(token,first)).status,401)
      assert.equal((await code(token)).status,202)
      await deliver()
      let current = lastCode()
      const invalid = current === '000000' ? '000001' : '000000'
      for (let attempt = 0; attempt < 5; attempt++) assert.equal((await verify(token,invalid)).status,401)
      assert.equal((await verify(token,current)).status,401)
      await db.query("UPDATE producer_challenges SET requested_at = now() - interval '2 minutes'")
      assert.equal((await code(token)).status,202)
      await deliver()
      current = lastCode()
      const results = await Promise.all([verify(token,current),verify(token,current)])
      assert.deepEqual(results.map(response => response.status).sort(),[204,401])
      outerCookie = readCookie(results.find(response => response.status === 204)!)
      const { verified,request:visible } = await (await view(token,outerCookie)).json()
      assert.equal(verified,true)
      assert.equal(visible.facility,'Gebze')
      assert.deepEqual(visible.items.map((item: { name:string }) => item.name),['Elektrik tüketimi','Profil üretimi'])
      assert.equal(visible.customer,undefined)
      const { rows: expectedItems } = await db.query('SELECT id FROM document_items WHERE request_id = $1 ORDER BY name',[request])
      assert.deepEqual(visible.items.map((item: { id:string }) => item.id),expectedItems.map(item => item.id))
      assert.equal((await call('/requests','GET',undefined,outerCookie)).status,401)
      await makeOpened()
      await deliver()
      assert.deepEqual(await (await view(lastToken(),outerCookie)).json(),{ verified:false })
    })
    await t.test('renewal, revocation and expiry close established access on the next request', async () => {
      assert.equal((await inviteAction(request,'renew')).status,204)
      assert.equal((await view(token,outerCookie)).status,404)
      assert.equal((await code(token)).status,404)
      await deliver()
      token = lastToken()
      assert.deepEqual(await (await view(token,outerCookie)).json(),{ verified:false })
      assert.equal((await code(token)).status,202)
      await deliver()
      outerCookie = readCookie(await verify(token,lastCode()))
      assert.equal((await (await view(token,outerCookie)).json()).verified,true)
      assert.equal((await inviteAction(request,'revoke')).status,204)
      assert.equal((await view(token,outerCookie)).status,404)
      assert.equal((await verify(token,lastCode())).status,404)
      assert.equal((await inviteAction(request,'renew')).status,204)
      await deliver()
      token = lastToken()
      assert.equal((await code(token)).status,202)
      await deliver()
      outerCookie = readCookie(await verify(token,lastCode()))
      await db.query("UPDATE invitations SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day' WHERE token_digest = $1",[tokenDigest(token)])
      assert.equal((await view(token,outerCookie)).status,404)
      assert.equal((await code(token)).status,404)
    })
    await t.test('Istanbul reminder eligibility is repeatable and refreshed before delivery', async () => {
      const shouldSend = await makeOpened()
      const noLongerOpen = await makeOpened()
      await db.query("UPDATE requests SET status = 'completed' WHERE id NOT IN ($1,$2) AND due_date = DATE '2099-02-11'",[shouldSend,noLongerOpen])
      await deliver()
      await deliver()
      assert.equal(await scheduleReminders(pool,'2099-02-09'),0)
      assert.equal(await scheduleReminders(pool,'2099-02-10'),2)
      assert.equal(await scheduleReminders(pool,'2099-02-10'),0)
      await db.query("UPDATE requests SET status = 'completed' WHERE id = $1",[noLongerOpen])
      const before = mails.length
      await deliverNext(pool,mailKey,config.origin,send,'2099-02-10')
      await deliverNext(pool,mailKey,config.origin,send,'2099-02-10')
      assert.equal(mails.length,before + 1)
      assert.match(mails.at(-1)?.subject ?? '',/hatırlatması/)
      assert.equal(await scheduleReminders(pool,'2099-02-10'),0)
    })
  } finally {
    await app.close()
    await pool.end()
  }
}
