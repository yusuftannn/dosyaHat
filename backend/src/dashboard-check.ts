import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import type { TestContext } from 'node:test'
import type pg from 'pg'
import { REQUEST_METRICS } from '../../shared/request-metrics.js'
import { createApp } from './app.js'
import { readConfig } from './config.js'
import { opaqueToken, tokenDigest } from './mail-crypto.js'

export async function verifyDashboard(t: TestContext, db: pg.Client, databaseUrl: string) {
  let instant = new Date('2041-02-10T20:59:59Z')
  const config = readConfig({ NODE_ENV:'test', DATABASE_URL:databaseUrl, MAIL_PAYLOAD_KEY:randomBytes(32).toString('hex') })
  const app = createApp(config,{scan:async()=>{},store:{
    async put(){},async promote(){},async get(){return Readable.from([])},async remove(){},
  }},()=>instant)
  const address = await app.listen({host:'127.0.0.1',port:0})+'/api'
  const insert = async (sql: string,args:unknown[] = []) => (await db.query<{id:string}>(sql,args)).rows[0].id
  const workspace = await insert("INSERT INTO workspaces (name) VALUES ('Dash A') RETURNING id")
  const foreign = await insert("INSERT INTO workspaces (name) VALUES ('Dash B') RETURNING id")
  async function member(role:string) {
    const user = await insert('INSERT INTO users (email) VALUES ($1) RETURNING id',[randomUUID()+'@example.invalid'])
    await db.query('INSERT INTO memberships (workspace_id,user_id,role) VALUES ($1,$2,$3)',[workspace,user,role])
    const token = opaqueToken()
    await db.query('INSERT INTO internal_sessions (workspace_id,user_id,token_digest) VALUES ($1,$2,$3)',[workspace,user,tokenDigest(token)])
    return { user, cookie:'dosyahat_session='+token }
  }
  const admin = await member('admin')
  const advisor = await member('consultant')
  async function customer(area:string,name:string,archived=false,assigned=false) {
    const id = await insert('INSERT INTO customers (workspace_id,name,archived_at) VALUES ($1,$2,CASE WHEN $3 THEN now() END) RETURNING id',[area,name,archived])
    const facility = await insert("INSERT INTO facilities (workspace_id,customer_id,name) VALUES ($1,$2,'Gebze') RETURNING id",[area,id])
    if (assigned) await db.query('INSERT INTO customer_assignments (workspace_id,customer_id,user_id) VALUES ($1,$2,$3)',[area,id,advisor.user])
    return { area,id,facility }
  }
  const visible = await customer(workspace,'Assigned',false,true)
  const hidden = await customer(workspace,'Unassigned')
  const archived = await customer(workspace,'Archived',true,true)
  const remote = await customer(foreign,'Other workspace')
  const period = await insert("INSERT INTO reporting_periods (workspace_id,name) VALUES ($1,'2041') RETURNING id",[workspace])
  const anotherPeriod = await insert("INSERT INTO reporting_periods (workspace_id,name) VALUES ($1,'2042') RETURNING id",[workspace])
  const remotePeriod = await insert("INSERT INTO reporting_periods (workspace_id,name) VALUES ($1,'2041') RETURNING id",[foreign])
  const request = (client:typeof visible,due:string,status='open',year=period) =>
    insert('INSERT INTO requests (workspace_id,customer_id,facility_id,period_id,due_date,status) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [client.area,client.id,client.facility,year,due,status])
  const item = (client:typeof visible,request:string) =>
    insert("INSERT INTO document_items (workspace_id,request_id,facility_id,scope,name) VALUES ($1,$2,$3,'facility','Belge') RETURNING id",
      [client.area,request,client.facility])
  const version = (area:string,request:string,item:string,sequence:number,status='in_review') =>
    insert(`INSERT INTO file_versions (workspace_id,request_id,item_id,version_number,object_key,file_name,content_type,size_bytes,content_sha256,
      review_status,reviewer_user_id,reviewed_at)
      VALUES ($1,$2,$3,$4,$5,'fixture.csv','text/csv',8,repeat('a',64),$6,
        CASE WHEN $6='accepted' THEN $7::uuid END,CASE WHEN $6='accepted' THEN now() END) RETURNING id`,
      [area,request,item,sequence,randomUUID(),status,admin.user])

  async function call(path:string,cookie=advisor.cookie,method='GET',body?:object) {
    return await fetch(address+path,{method,headers:{Cookie:cookie,Origin:config.origin,
      ...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined})
  }
  async function data(path:string,cookie?:string) {
    const response = await call(path,cookie)
    assert.equal(response.status,200)
    return response.json()
  }
  const filters = '?customer='+visible.id+'&period='+period
  const dashboard = () => data('/dashboard'+filters)
  try {
    const today = await request(visible,'2041-02-10')
    const double = await request(visible,'2041-02-09')
    for (let i=0;i<2;i++) await version(workspace,double,await item(visible,double),1)
    const pastOnly=await request(visible,'2041-02-10')
    const historyItem=await item(visible,pastOnly)
    await version(workspace,pastOnly,historyItem,1)
    await version(workspace,pastOnly,historyItem,2,'accepted')
    for (let i=0;i<26;i++) await request(visible,'2041-02-09')
    await request(visible,'2041-02-08','open',anotherPeriod)
    const hiddenIds:string[]=[]
    for (const client of [hidden,remote,archived]) {
      const id=await request(client,'2041-02-08','open',client.area===workspace?period:remotePeriod)
      hiddenIds.push(id)
      await version(client.area,id,await item(client,id),1)
    }
    await request(visible,'2041-02-08','completed')
    const unfinished=await request(visible,'2041-02-08','completed')
    await item(visible,unfinished)

    await t.test('dashboard and both list pages agree with filters and one count per request',async()=>{
      const model=await dashboard()
      assert.deepEqual(model.counts,{overdue:27,review:1,delivery:0})
      assert.equal(model.work.length,5)
      assert.equal(new Set(model.work.map((row:{id:string})=>row.id)).size,5)
      assert.deepEqual(model.work.map((row:{id:string})=>row.id),model.work.map((row:{id:string})=>row.id).sort())
      for (const metric of REQUEST_METRICS) {
        const list=await data('/requests'+filters+'&metric='+metric)
        assert.equal(list.total,model.counts[metric])
      }
      const last=await data('/requests'+filters+'&metric=overdue&page=2')
      assert.equal(last.total,27)
      assert.equal(last.requests.length,2)
      const reviewing=await data('/requests'+filters+'&metric=review')
      assert.deepEqual(reviewing.requests.map((row:{id:string})=>row.id),[double])
      assert.equal((await data('/dashboard?customer='+visible.id+'&period='+anotherPeriod)).counts.overdue,1)
      assert.equal((await call('/requests?metric=invalid')).status,400)
    })

    await t.test('only the next Istanbul day counts today as overdue',async()=>{
      assert.equal((await data('/requests/'+today)).overdue,false)
      instant=new Date('2041-02-10T21:00:00Z')
      assert.equal((await dashboard()).counts.overdue,29)
      assert.equal((await data('/requests'+filters+'&metric=overdue')).total,29)
      assert.equal((await data('/requests/'+today)).overdue,true)
    })

    await t.test('scope excludes unassigned, archived and foreign customers; removal takes effect immediately',async()=>{
      const model=await data('/dashboard')
      assert.equal(model.counts.review,1)
      assert.deepEqual(model.customers.map((value:{id:string})=>value.id),[visible.id])
      assert(model.work.every((row:{id:string})=>!hiddenIds.includes(row.id)))
      const rows=await data('/requests?metric=review')
      assert.deepEqual(rows.requests.map((row:{id:string})=>row.id),[double])
      assert.equal((await data('/dashboard',admin.cookie)).counts.review,2)
      assert.equal((await data('/requests?customer='+archived.id)).total,1)
      for (const id of [hidden.id,archived.id,remote.id]) {
        assert.deepEqual((await data('/dashboard?customer='+id)).counts,{overdue:0,review:0,delivery:0})
        assert.equal((await data('/requests?metric=review&customer='+id)).total,0)
      }
      await db.query('DELETE FROM customer_assignments WHERE (workspace_id,customer_id,user_id)=($1,$2,$3)',[workspace,visible.id,advisor.user])
      assert.equal((await dashboard()).counts.overdue,0)
      assert.equal((await data('/requests'+filters+'&metric=overdue')).total,0)
      await db.query('INSERT INTO customer_assignments (workspace_id,customer_id,user_id) VALUES ($1,$2,$3)',[workspace,visible.id,advisor.user])
    })

    await t.test('partial publication, revoked sharing and a newly accepted version follow the same delivery rule',async()=>{
      const id=await request(visible,'2041-02-14','completed')
      const items:string[]=[]
      const versions:string[]=[]
      for (let index=0;index<3;index++) {
        const idItem=await item(visible,id)
        items.push(idItem)
        versions.push(await version(workspace,id,idItem,2,'accepted'))
      }
      const base='/requests/'+id+'/packages'
      const delivery = async (count:number) => {
        assert.equal((await dashboard()).counts.delivery,count)
        assert.equal((await data('/requests'+filters+'&metric=delivery')).total,count)
      }
      async function draft(indices:number[]) {
        const response=await call(base,advisor.cookie,'POST',{title:'Paylaşım',language:'tr',email:'dashboard@example.invalid',
          items:indices.map(index=>({itemId:items[index],versionId:versions[index],displayName:''}))})
        assert.equal(response.status,201,JSON.stringify(await response.clone().json()))
        return (await response.json()).id as string
      }
      const publish=(id:string)=>call(base+'/'+id+'/publish',advisor.cookie,'POST')
      await delivery(1)
      const partial=await draft([0,1])
      await delivery(1)
      assert.equal((await publish(partial)).status,204)
      await delivery(1)
      assert.equal((await publish(await draft([2]))).status,204)
      await delivery(0)
      assert.equal((await call(base+'/'+partial+'/revoke',advisor.cookie,'POST')).status,204)
      await delivery(0)

      const token=opaqueToken(), session=opaqueToken()
      const invite=await insert(`INSERT INTO invitations (workspace_id,request_id,kind,email,token_digest,expires_at)
        VALUES ($1,$2,'producer','dashboard@example.invalid',$3,now()+interval '7 days') RETURNING id`,[workspace,id,tokenDigest(token)])
      await db.query(`INSERT INTO producer_sessions (workspace_id,invitation_id,token_digest,expires_at)
        VALUES ($1,$2,$3,now()+interval '12 hours')`,[workspace,invite,tokenDigest(session)])
      const upload=await fetch(address+'/producer/items/'+items[0]+'/upload',{method:'POST',headers:{
        Origin:config.origin,Cookie:'dosyahat_producer='+session,'Content-Type':'application/octet-stream',
        'X-Invite-Token':token,'X-Upload-Attempt':randomUUID(),'X-File-Name':'new.csv',
      },body:'a,b\n1,3\n'})
      assert.equal(upload.status,200)
      const uploaded=await upload.json()
      assert.equal(uploaded.version,3)
      versions[0]=uploaded.id
      assert.equal((await dashboard()).counts.review,2)
      await delivery(0)
      assert.equal((await call('/requests/'+id+'/items/'+items[0]+'/review',advisor.cookie,'POST',
        {versionId:versions[0],decision:'accepted'})).status,204)
      assert.equal((await dashboard()).counts.review,1)
      await delivery(1)
      assert.equal((await publish(await draft([0]))).status,204)
      await delivery(0)
    })
  } finally {
    await app.close()
  }
}
