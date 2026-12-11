import assert from 'node:assert/strict'
import { createHash,randomBytes,randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import { Readable } from 'node:stream'
import type { TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import { MAX_FILE_BYTES } from '../../shared/file-policy.js'
import { createApp } from './app.js'
import { readConfig } from './config.js'
import { hashPassword } from './credentials.js'
import { cleanupUploads } from './file-transfer.js'
import { opaqueToken,tokenDigest } from './mail-crypto.js'
import { RequestError } from './request-data.js'
import { fileUnavailable, type Storage } from './storage.js'

const seedId = (key: string) => createHash('md5').update('pilot:' + key).digest('hex')
  .replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5')

export async function verifyFileTransfers(t: TestContext,db: pg.Client,databaseUrl: string) {
  const config = readConfig({ NODE_ENV:'test',DATABASE_URL:databaseUrl })
  const objects = new Map<string,Buffer>()
  const store: Storage = {
    async put(key,path) { objects.set(key,await readFile(path)) },
    async promote(from,to) { objects.set(to,objects.get(from)!) },
    async get(key) { const bytes = objects.get(key); if (!bytes) throw fileUnavailable(); return Readable.from(bytes) },
    async remove(key) { objects.delete(key) },
  }
  let scanMode = (async () => {}) as (path:string) => Promise<void>
  const app = createApp(config,{ store,scan:path => scanMode(path) })
  const cleanupPool = new pg.Pool({ connectionString:databaseUrl })
  const workspace = seedId('workspace')
  const request = seedId('request')
  const item = seedId('summary')
  const gas = seedId('gas')
  const oldVersion = seedId('summary-v2')
  const v3 = seedId('summary-v3')
  const consultant = seedId('consultant')
  const token = opaqueToken()
  const producer = opaqueToken()
  const password = randomBytes(20).toString('hex')
  const attachment = 'Üretim-çelik-2026.csv'
  const v4Bytes = Buffer.from('ürün,değer\nçelik,18\n')
  const v5Bytes = Buffer.from('ürün,değer\nçelik,19\n')
  const uploadUrl = '/producer/items/'
  const address = await app.listen({ host:'127.0.0.1',port:0 }) + '/api'
  const producerCookie = 'dosyahat_producer=' + producer
  let newVersion = ''
  try {
    await db.query('DELETE FROM login_attempts')
    const invite = randomUUID()
    await db.query(`
      INSERT INTO invitations (workspace_id,id,kind,request_id,email,token_digest,expires_at)
      VALUES ($1,$2,'producer',$3,'file-producer@example.invalid',$4,now() + interval '7 days')
    `,[workspace,invite,request,tokenDigest(token)])
    await db.query(`
      INSERT INTO producer_sessions (token_digest,workspace_id,invitation_id,expires_at)
      VALUES ($1,$2,$3,now() + interval '12 hours')
    `,[tokenDigest(producer),workspace,invite])
    const hashed = await hashPassword(password)
    async function login(label: string,scope: string,role: string) {
      const email = label + '@example.invalid'
      const { rows:[user] } = await db.query('INSERT INTO users (email,password_hash) VALUES ($1,$2) RETURNING id',[email,hashed])
      await db.query('INSERT INTO memberships (workspace_id,user_id,role) VALUES ($1,$2,$3)',[scope,user.id,role])
      const response = await fetch(address + '/session/login',{ method:'POST',headers:{ Origin:config.origin,'Content-Type':'application/json' },
        body:JSON.stringify({ email,password }) })
      assert.equal(response.status,204)
      return { id:user.id,cookie:response.headers.get('set-cookie')!.split(';')[0] }
    }
    const admin = await login('file-admin',workspace,'admin')
    const other = await login('file-other-admin',seedId('other-workspace'),'admin')
    const advisor = await login('file-adv',workspace,'consultant')
    const count = async () => (await db.query('SELECT count(*)::int AS n FROM file_versions WHERE workspace_id = $1 AND request_id = $2 AND item_id = $3',[workspace,request,item])).rows[0].n
    const status = async () => (await db.query('SELECT status FROM requests WHERE workspace_id = $1 AND id = $2',[workspace,request])).rows[0].status
    const headers = (attempt: string,name: string,cookie: string) => ({
      Origin:config.origin, Cookie:cookie,'Content-Type':'application/octet-stream',
      'X-Upload-Attempt':attempt,'X-File-Name':encodeURIComponent(name),'X-Invite-Token':token,
    })
    const upload = (body: Buffer,attempt = randomUUID(),name = attachment,itemId = item,cookie = producerCookie) =>
      fetch(address + uploadUrl + itemId + '/upload',{ method:'POST',headers:headers(attempt,name,cookie),body:new Uint8Array(body) })
    const download = (version:string,cookie:string,requestId = request) =>
      fetch(address + '/requests/' + requestId + '/versions/' + version + '/download',{ headers:{ Cookie:cookie } })

    await t.test('interrupted completed upload and same latest bytes preserve state; new content opens the request',async () => {
      await db.query(`
        UPDATE file_versions SET review_status = 'accepted',reviewer_user_id = $3,reviewed_at = now(),content_sha256 = $4
        WHERE (workspace_id,request_id,id) = ($1,$2,$5)
      `,[workspace,request,consultant,tokenDigest(v4Bytes.toString()),v3])
      await db.query("UPDATE requests SET status = 'completed' WHERE workspace_id = $1 AND id = $2",[workspace,request])
      const attempt = randomUUID()
      const socket = http.request(address + uploadUrl + item + '/upload',{ method:'POST',
        headers:{ ...headers(attempt,attachment,producerCookie),'Content-Length':v5Bytes.length } })
      socket.on('error',() => {})
      socket.write(v5Bytes.subarray(0,5))
      try {
        for (let index = 0; index < 60; index++) {
          if ((await db.query('SELECT 1 FROM upload_attempts WHERE id = $1',[attempt])).rowCount) break
          await delay(20)
        }
        assert.equal((await db.query('SELECT 1 FROM upload_attempts WHERE id = $1',[attempt])).rowCount,1)
      } finally { socket.destroy() }
      assert.equal(await count(),3)
      assert.equal(await status(),'completed')
      const same = await upload(v4Bytes)
      assert.equal(same.status,200)
      assert.deepEqual(await same.json(),{ id:v3,version:3,deduplicated:true })
      assert.equal(await status(),'completed')

      const result = await upload(v5Bytes,attempt)
      assert.equal(result.status,200)
      const response = await result.json()
      newVersion = response.id
      assert.deepEqual(response,{ id:newVersion,version:4,deduplicated:false })
      assert.deepEqual(await (await upload(v5Bytes,attempt)).json(),response)
      assert.equal((await upload(v4Bytes,attempt)).status,409)
      assert.equal((await upload(v5Bytes,attempt,attachment,gas)).status,409)
      assert.equal(await status(),'open')
      assert.equal(await count(),4)
      assert.equal((await db.query('SELECT review_status FROM file_versions WHERE id = $1',[newVersion])).rows[0].review_status,'in_review')
      assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_events WHERE version_id = $1 AND action = 'file.uploaded'",[newVersion])).rows[0].n,1)
      const snapshot = await db.query('SELECT 1 FROM package_items WHERE version_id = $1 AND package_id = $2',[oldVersion,seedId('package')])
      assert.equal(snapshot.rowCount,1)
    })

    await t.test('download streams original authorized bytes, protects archive and hides other customer scopes',async () => {
      const file = await download(newVersion,admin.cookie)
      assert.equal(file.status,200)
      assert.match(file.headers.get('content-disposition') ?? '',/attachment;.*filename\*=UTF-8''%C3%9Cretim/)
      assert.deepEqual(Buffer.from(await file.arrayBuffer()),v5Bytes)
      assert.equal((await download(newVersion,other.cookie)).status,404)
      assert.equal((await download(newVersion,advisor.cookie)).status,404)
      assert.equal((await download(newVersion,producerCookie)).status,401)
      assert.equal((await upload(v5Bytes,randomUUID(),attachment,item,admin.cookie)).status,401)
      await db.query('INSERT INTO customer_assignments (workspace_id,customer_id,user_id) VALUES ($1,$2,$3)',
        [workspace,seedId('customer'),advisor.id])
      await db.query('UPDATE customers SET archived_at = now() WHERE workspace_id = $1 AND id = $2',[workspace,seedId('customer')])
      const archived = await download(newVersion,advisor.cookie)
      assert.equal(archived.status,200)
      await archived.arrayBuffer()
      assert.equal((await upload(v5Bytes)).status,404)
      await db.query('UPDATE customers SET archived_at = NULL WHERE workspace_id = $1 AND id = $2',[workspace,seedId('customer')])
      assert.equal((await download(oldVersion,admin.cookie)).status,404)
    })

    await t.test('limits, invalid formats and scanner errors do not create visible versions',async () => {
      const oversized = await new Promise<number | undefined>((resolve,reject) => {
        const blocked = http.request(address + uploadUrl + item + '/upload',{ method:'POST',
          headers:{ ...headers(randomUUID(),attachment,producerCookie),'Content-Length':MAX_FILE_BYTES + 1 } },
        response => { response.resume(); resolve(response.statusCode) })
        blocked.on('error',reject)
        blocked.flushHeaders()
      })
      assert.equal(oversized,413)
      assert.equal((await upload(Buffer.from('not a PDF'),randomUUID(),'bad.pdf')).status,415)
      assert.equal((await upload(Buffer.from('not an XLSX'),randomUUID(),'bad.xlsx')).status,415)
      assert.equal((await upload(Buffer.from('no columns'),randomUUID(),'bad.csv')).status,415)
      assert.equal((await upload(Buffer.from([255,44,97]),randomUUID(),'bad.csv')).status,415)
      assert.equal((await upload(Buffer.alloc(0))).status,400)
      try {
        for (const [statusCode,code] of [[422,'malware_detected'],[503,'scanner_unavailable']] as const) {
          scanMode = async () => { throw new RequestError(statusCode,code,'Test tarama sonucu.') }
          const rejected = await upload(v4Bytes)
          assert.equal(rejected.status,statusCode)
          assert.equal((await rejected.json()).error.code,code)
        }
      } finally { scanMode = async () => {} }
      assert.equal(await count(),4)
    })

    await t.test('concurrent equal contents create one version and a foreign request item is rejected',async () => {
      const body = Buffer.from('a,b\n1,3\n')
      const responses = await Promise.all([upload(body),upload(body)])
      assert.deepEqual(responses.map(response => response.status),[200,200])
      const results = await Promise.all(responses.map(response => response.json()))
      assert.equal(results[0].id,results[1].id)
      assert.deepEqual(results.map(result => result.deduplicated).sort(),[false,true])
      const { rows:[different] } = await db.query('SELECT id FROM document_items WHERE workspace_id = $1 AND request_id <> $2 LIMIT 1',[workspace,request])
      assert(different?.id)
      assert.equal((await upload(body,randomUUID(),attachment,different.id)).status,404)
      assert.equal(await count(),5)
    })

    await t.test('a failed DB commit leaves an orphan for cleanup and existing object references are protected',async () => {
      await db.query(`
        CREATE FUNCTION reject_upload_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'Upload fixture failure'; END $$;
        CREATE TRIGGER reject_upload_fixture BEFORE INSERT ON file_versions FOR EACH ROW
          WHEN (NEW.file_name = 'db-failure.csv') EXECUTE FUNCTION reject_upload_fixture();
      `)
      const before = objects.size
      try { assert.equal((await upload(Buffer.from('a,b\n4,5'),randomUUID(),'db-failure.csv')).status,500) }
      finally { await db.query('DROP TRIGGER reject_upload_fixture ON file_versions; DROP FUNCTION reject_upload_fixture()') }
      assert.equal(await count(),5)
      assert.equal(objects.size,before + 2)
      const reference = (await db.query('SELECT object_key FROM file_versions WHERE id = $1',[newVersion])).rows[0].object_key
      await db.query('UPDATE upload_objects SET cleanup_after = now()')
      await cleanupUploads(cleanupPool,store,100)
      await cleanupUploads(cleanupPool,store,100)
      assert.deepEqual(objects.get(reference),v5Bytes)
      assert.equal(objects.size,2)
    })

    await t.test('revocation while scanning stops final registration and blocks a successful replay',async () => {
      let reached!: () => void
      let release!: () => void
      const scanning = new Promise<void>(resolve => { reached = resolve })
      const held = new Promise<void>(resolve => { release = resolve })
      scanMode = async () => { reached(); await held }
      const uploading = upload(Buffer.from('a,b\n5,6'))
      try {
        await Promise.race([scanning,uploading.then(() => { throw Error('Upload stopped before scanning.') })])
        const response = await fetch(address + '/requests/' + request + '/invitation/revoke',{ method:'POST',
          headers:{ Origin:config.origin,Cookie:admin.cookie } })
        assert.equal(response.status,204)
      } finally { release() }
      assert.equal((await uploading).status,404)
      assert.equal(await count(),5)
      assert.equal((await upload(v5Bytes)).status,404)
    })
  } finally {
    await app.close()
    await cleanupPool.end()
  }
}
