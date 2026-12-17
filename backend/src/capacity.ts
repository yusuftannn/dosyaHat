import type pg from 'pg'
import { validId } from './credentials.js'
import { RequestError, transaction, type Actor } from './request-data.js'

export function label(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 120 || value.includes('\0'))
    throw new RequestError(400,'invalid_name','1–120 karakterlik bir ad girin.')
  return value.trim()
}

async function lock(db: pg.PoolClient, workspace: string) {
  // Also serialize the very first plan assignment, when no subscription exists.
  if (!validId(workspace) || !(await db.query('SELECT id FROM workspaces WHERE id=$1 FOR NO KEY UPDATE',[workspace])).rowCount)
    throw new RequestError(404,'workspace_missing','Çalışma alanı bulunamadı.')
  return (await db.query('SELECT plan,active_customer_limit AS capacity FROM subscriptions WHERE workspace_id=$1 FOR UPDATE',[workspace])).rows[0]
}

export function setPlan(pool: pg.Pool, workspace: string, plan: string, raw: string, operator: string) {
  return transaction(pool,async db => {
    const previous = await lock(db,workspace)
    const capacity = Number(raw)
    if (!/^[1-9]\d*$/.test(raw) || capacity > 2147483647) throw Error('Limit 1–2147483647 arasında tam sayı olmalıdır.')
    const next = { plan:label(plan),capacity }
    const actor = label(operator)
    if (previous?.plan === next.plan && previous.capacity === capacity) return 'Değişiklik yok.'
    await db.query(`INSERT INTO subscriptions(workspace_id,plan,active_customer_limit) VALUES ($1,$2,$3)
      ON CONFLICT(workspace_id) DO UPDATE SET plan=$2,active_customer_limit=$3,updated_at=clock_timestamp()`,[workspace,next.plan,capacity])
    await db.query(`INSERT INTO audit_events(workspace_id,actor_kind,operator_ref,action,details,created_at)
      VALUES ($1,'operator',$2,'subscription.changed',$3,clock_timestamp())`,[workspace,actor,{previous:previous ?? null,next}])
    return 'Plan kaydedildi.'
  })
}

export function changeCustomer(pool: pg.Pool, actor: Actor, action: 'create'|'archive'|'activate', value: unknown) {
  return transaction(pool,async db => {
    const {workspace_id:w,user_id:u} = actor
    const plan = await lock(db,w)
    if (!(await db.query("SELECT 1 FROM memberships WHERE workspace_id=$1 AND user_id=$2 AND role='admin' FOR SHARE",[w,u])).rowCount)
      throw new RequestError(403,'admin_required','Yönetici yetkisi gerekir.')
    let id: string
    if (action !== 'create') {
      const current = typeof value === 'string' && validId(value) &&
        (await db.query('SELECT archived_at FROM customers WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[w,value])).rows[0]
      if (!current) throw new RequestError(404,'missing_customer','Müşteri bulunamadı.')
      if (!!current.archived_at === (action === 'archive')) return {id:value}
    }
    if (action !== 'archive') {
      if (!plan) throw new RequestError(409,'missing_plan','Plan tanımlı değil. DosyaHat işletmecisine başvurun.')
      const {rows:[{used}]} = await db.query('SELECT count(*)::int AS used FROM customers WHERE workspace_id=$1 AND archived_at IS NULL',[w])
      if (used >= plan.capacity) throw new RequestError(409,'capacity_full',`Aktif müşteri limiti dolu (${used}/${plan.capacity}). Bir müşteriyi arşivleyin veya limit artışı isteyin.`)
    }
    if (action === 'create') {
      id = (await db.query('INSERT INTO customers(workspace_id,name) VALUES ($1,$2) RETURNING id',[w,label(value)])).rows[0].id
    } else {
      id = value as string
      await db.query(`UPDATE customers SET archived_at=CASE WHEN $3 THEN clock_timestamp() END,updated_at=clock_timestamp()
        WHERE workspace_id=$1 AND id=$2`,[w,id,action==='archive'])
      if (action === 'archive') await db.query(`
        WITH closed AS (
          UPDATE invitations i SET revoked_at=clock_timestamp()
          FROM requests r LEFT JOIN delivery_packages p ON (p.workspace_id,p.request_id)=(r.workspace_id,r.id)
          WHERE i.workspace_id=$1 AND r.workspace_id=$1 AND r.customer_id=$2 AND i.revoked_at IS NULL
            AND (i.request_id=r.id OR i.package_id=p.id)
          RETURNING i.id,i.package_id,r.id AS request_id
        )
        INSERT INTO audit_events(workspace_id,customer_id,actor_kind,actor_user_id,action,request_id,package_id,details)
        SELECT $1,$2,'membership',$3,CASE WHEN package_id IS NULL THEN 'invitation.revoked' ELSE 'package.revoked' END,
          request_id,package_id,jsonb_build_object('invitationId',id) FROM closed`,[w,id,u])
    }
    await db.query(`INSERT INTO audit_events(workspace_id,customer_id,actor_kind,actor_user_id,action)
      VALUES ($1,$2,'membership',$3,$4)`,[w,id,u,'customer.'+({create:'created',archive:'archived',activate:'activated'})[action]])
    return {id}
  })
}
