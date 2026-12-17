import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import type { TestContext } from 'node:test'
import pg from 'pg'
import { createApp } from './app.js'
import { readConfig } from './config.js'
import { hashPassword } from './credentials.js'
import { deliverNext,type Mail } from './mail-outbox.js'
import { fileUnavailable,type Storage } from './storage.js'

const fixture=(key:string)=>createHash('md5').update('pilot:'+key).digest('hex')
  .replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5')

export async function verifyDelivery(t:TestContext,db:pg.Client,databaseUrl:string) {
  const key=randomBytes(32)
  const config=readConfig({NODE_ENV:'test',DATABASE_URL:databaseUrl,MAIL_PAYLOAD_KEY:key.toString('hex')})
  const stored=new Map<string,Buffer>()
  const store:Storage={
    async put(){throw Error('Not used by fixture')},async promote(){throw Error('Not used by fixture')},
    async get(key){const value=stored.get(key);if(!value) throw fileUnavailable();return Readable.from([value])},
    async remove(key){stored.delete(key)},
  }
  const app=createApp(config,{store,scan:async()=>{}})
  const pool=new pg.Pool({connectionString:databaseUrl})
  const workspace=fixture('workspace'),customer=fixture('customer'),facility=fixture('facility'),period=fixture('period')
  const password=randomBytes(24).toString('hex')
  const hash=await hashPassword(password)
  await db.query('DELETE FROM login_attempts')
  const {rows:[created]}=await db.query(`INSERT INTO requests (workspace_id,customer_id,facility_id,period_id,due_date,status)
    VALUES ($1,$2,$3,$4,'2090-01-01','open') RETURNING id`,[workspace,customer,facility,period])
  const request=created.id as string
  const {rows:items}=await db.query<{id:string}>(`INSERT INTO document_items (workspace_id,request_id,facility_id,scope,name)
    SELECT $1,$2,$3,'facility',name FROM unnest(ARRAY['Bir','İki','Üç']) name RETURNING id`,[workspace,request,facility])
  async function add(index:number,version:number,shouldStore=true) {
    const object='delivery-fixture/'+request+'/'+index+'/'+version
    if(shouldStore) stored.set(object,Buffer.from('same-original-bytes-v'+version))
    const {rows:[row]}=await db.query(`INSERT INTO file_versions (workspace_id,request_id,item_id,version_number,
      object_key,file_name,content_type,size_bytes,content_sha256) VALUES ($1,$2,$3,$4,$5,'orijinal.csv','text/csv',20,repeat('a',64))
      RETURNING id`,[workspace,request,items[index].id,version,object])
    return row.id as string
  }
  const recipient='delivery-check@example.invalid'
  const mail:Mail[]=[]
  try {
    const address=await app.listen({host:'127.0.0.1',port:0})+'/api'
    const call=(path:string,method='GET',body?:object,cookie?:string)=>fetch(address+path,{method,
      headers:{Origin:config.origin,...(body?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{})},
      body:body?JSON.stringify(body):undefined})
    const cookieFrom=(response:Response)=>response.headers.get('set-cookie')?.split(';')[0]
    async function login(name:string,role:string,assigned=false) {
      const email=name+'@example.invalid'
      const {rows:[user]}=await db.query('INSERT INTO users (email,password_hash) VALUES ($1,$2) RETURNING id',[email,hash])
      await db.query('INSERT INTO memberships (workspace_id,user_id,role) VALUES ($1,$2,$3)',[workspace,user.id,role])
      if (assigned) await db.query('INSERT INTO customer_assignments (workspace_id,customer_id,user_id) VALUES ($1,$2,$3)',[workspace,customer,user.id])
      const response=await call('/session/login','POST',{email,password})
      assert.equal(response.status,204)
      return cookieFrom(response)!
    }
    const admin=await login('delivery-admin','admin'),advisor=await login('delivery-advisor','consultant',true)
    const outsider=await login('delivery-outsider','consultant')
    const base='/requests/'+request
    const packages=base+'/packages'
    const decide=(index:number,versionId:string,decision='accepted',reason='',cookie=advisor)=>
      call(base+'/items/'+items[index].id+'/review','POST',{versionId,decision,reason},cookie)
    const status=async()=>(await db.query('SELECT status FROM requests WHERE workspace_id=$1 AND id=$2',[workspace,request])).rows[0].status
    const v1=await add(0,1)
    let v2='',v3='',b='',c='',published='',stale='',token='',outer=''
    function draft(title:string,first=v2){
      return {title,email:recipient,language:'en',items:[
        {itemId:items[0].id,versionId:first,displayName:'First document'},
        {itemId:items[1].id,versionId:b,displayName:'Second document'},
      ]}
    }
    async function create(title:string) {
      const response=await call(packages,'POST',draft(title),admin)
      assert.equal(response.status,201,JSON.stringify(await response.clone().json()))
      return (await response.json()).id as string
    }
    const publish=(id:string,cookie=admin)=>call(packages+'/'+id+'/publish','POST',undefined,cookie)
    const view=(value=token,cookie=outer)=>call('/recipient/view','POST',{token:value},cookie)
    const download=(item=items[0].id,cookie=outer)=>call('/recipient/items/'+item+'/download','POST',{token},cookie)

    await t.test('review reason is required; concurrent decisions have one event; next version preserves history',async()=>{
      assert.equal((await decide(0,v1,'revision_requested','   ')).status,400)
      assert.equal((await decide(0,v1,'accepted','',outsider)).status,404)
      assert.equal((await decide(0,v1,'revision_requested',' Yeni dönem gerekli. ')).status,204)
      v2=await add(0,2)
      assert.equal((await decide(0,v1)).status,409)
      const decisions=await Promise.all([decide(0,v2,'accepted','',admin),decide(0,v2,'accepted')])
      assert.deepEqual(decisions.map(x=>x.status).sort(),[204,409])
      const {rows:[previous]}=await db.query('SELECT review_status,revision_reason FROM file_versions WHERE id=$1',[v1])
      assert.deepEqual(previous,{review_status:'revision_requested',revision_reason:'Yeni dönem gerekli.'})
      assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_events WHERE version_id=$1 AND action='file.accepted'",[v2])).rows[0].n,1)
    })
    await t.test('completion requires every item; concurrent publish creates one delivery',async()=>{
      b=await add(1,1)
      const reviewRace=await Promise.all([decide(1,b),decide(1,b,'revision_requested','Karşılaştırma ekleyin.',admin)])
      assert.deepEqual(reviewRace.map(result=>result.status).sort(),[204,409])
      assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_events WHERE version_id=$1 AND action IN ('file.accepted','file.revision_requested')",[b])).rows[0].n,1)
      if (reviewRace[1].status===204) {
        b=await add(1,2)
        assert.equal((await decide(1,b)).status,204)
      }
      assert.equal(await status(),'open')
      assert.equal((await call(packages,'POST',draft('Incomplete'),admin)).status,409)
      c=await add(2,1)
      assert.equal((await decide(2,c)).status,204)
      assert.equal(await status(),'completed')
      published=await create('Delivery v2')
      stale=await create('Next delivery')
      assert.equal((await publish(published,outsider)).status,404)
      const responses=await Promise.all([publish(published),publish(published)])
      assert.deepEqual(responses.map(x=>x.status).sort(),[204,409])
      const {rows:[row]}=await db.query(`SELECT count(*)::int AS n FROM mail_jobs j JOIN invitations i
        ON (i.workspace_id,i.id)=(j.workspace_id,j.invitation_id)
        WHERE i.package_id=$1 AND j.kind='invitation'`,[published])
      assert.equal(row.n,1)
      assert.equal((await call(packages+'/'+published,'PUT',draft('Mutated'),admin)).status,409)
    })
    await t.test('recipient code and cookie isolate the selected package; upload leaves v2 downloadable',async()=>{
      while(await deliverNext(pool,key,config.origin,async message=>{mail.push(message)})) { /* Drain test outbox. */ }
      token=mail.find(message=>message.to===recipient&&message.subject.endsWith('Delivery package'))?.text.match(/#([\w-]{43})/)?.[1]??''
      assert(token)
      assert.deepEqual(await (await view(token,'')).json(),{verified:false,language:'en'})
      assert.equal((await call('/producer/code','POST',{token})).status,404)
      assert.equal((await call('/recipient/code','POST',{token})).status,202)
      while(await deliverNext(pool,key,config.origin,async message=>{mail.push(message)})) { /* Drain verification. */ }
      const code=mail.find(message=>message.to===recipient&&message.subject.endsWith('Verification code'))?.text.match(/\b\d{6}\b/)?.[0]
      assert(code)
      const verified=await call('/recipient/verify','POST',{token,code})
      assert.equal(verified.status,204);outer=cookieFrom(verified)!
      assert.equal((await call('/recipient/verify','POST',{token,code})).status,401)
      const snapshot=await (await view()).json()
      assert.equal(snapshot.verified,true)
      assert.deepEqual(snapshot.items.map((row:{id:string})=>row.id),items.slice(0,2).map(row=>row.id))
      assert.equal(JSON.stringify(snapshot).includes('revision_reason'),false)
      assert.equal(JSON.stringify(snapshot).includes('object_key'),false)
      assert.equal((await download(items[2].id)).status,404)
      assert.equal((await call('/customers','GET',undefined,outer)).status,401)
      assert.equal((await view(randomBytes(32).toString('base64url'))).status,404)
      v3=await add(0,3)
      await db.query("UPDATE requests SET status='open' WHERE (workspace_id,id)=($1,$2)",[workspace,request])
      await db.query("UPDATE customers SET name='Changed source' WHERE (workspace_id,id)=($1,$2)",[workspace,customer])
      assert.equal((await (await view()).json()).snapshot.customer,snapshot.snapshot.customer)
      assert.equal(await (await download()).text(),'same-original-bytes-v2')
      assert.equal((await publish(stale)).status,409)
      assert.equal((await decide(0,v3)).status,204)
      assert.equal((await publish(stale)).status,409)
      assert.equal((await call(packages+'/'+stale,'PUT',draft('Next delivery',v3),admin)).status,200)
      assert.equal((await publish(stale)).status,204)
      while(await deliverNext(pool,key,config.origin,async message=>{mail.push(message)})) { /* Deliver second package. */ }
      const secondToken=mail.filter(message=>message.to===recipient&&message.subject.endsWith('Delivery package')).at(-1)?.text.match(/#([\w-]{43})/)?.[1]
      assert(secondToken && secondToken!==token)
      assert.deepEqual(await (await view(secondToken)).json(),{verified:false,language:'en'})
    })
    await t.test('revoked access and missing storage return safe errors',async()=>{
      const missing=await add(0,4,false)
      await db.query("UPDATE requests SET status='open' WHERE id=$1",[request])
      assert.equal((await decide(0,missing)).status,204)
      const draftResponse=await call(packages,'POST',draft('Missing',missing),admin)
      assert.equal(draftResponse.status,201)
      const response=await publish((await draftResponse.json()).id)
      assert.equal(response.status,409)
      assert.match((await response.json()).error.message,/depoda bulunamadı/)
      assert.equal((await call(packages+'/'+published+'/revoke','POST',undefined,admin)).status,204)
      assert.equal((await view()).status,404)
      assert.equal((await download()).status,404)
      const list=await (await call(packages,'GET',undefined,admin)).json()
      assert.equal(list.find((row:{id:string})=>row.id===published).shareActive,false)
    })
    await t.test('archive closes producer and recipient links permanently while assigned staff retain read access',async()=>{
      const email='archive@example.invalid'
      const renew=()=>call(base+'/invitation/renew','POST',{email},admin)
      assert.equal((await renew()).status,204)
      while(await deliverNext(pool,key,config.origin,async message=>{mail.push(message)})) { /* drain */ }
      const producer=mail.find(m=>m.to===email)?.text.match(/#([\w-]{43})/)?.[1]
      const recipientToken=mail.filter(m=>m.to===recipient&&m.subject.endsWith('Delivery package')).at(-1)?.text.match(/#([\w-]{43})/)?.[1]
      assert(producer && recipientToken)
      const producerView=()=>call('/producer/view','POST',{token:producer})
      assert.equal((await producerView()).status,200)
      assert.equal((await view(recipientToken)).status,200)
      for (const action of ['archive','activate']) {
        assert.equal((await call('/customers/'+customer+'/'+action,'POST',undefined,admin)).status,200)
        assert.equal((await producerView()).status,404)
        assert.equal((await view(recipientToken)).status,404)
        assert.equal((await call(base,'GET',undefined,advisor)).status,200)
        assert.equal((await call(packages,'GET',undefined,advisor)).status,200)
        if (action==='archive') assert.equal((await renew()).status,409)
      }
    })
  } finally {await app.close();await pool.end()}
}
