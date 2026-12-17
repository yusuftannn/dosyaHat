import pg from 'pg'
import { readConfig } from './config.js'
import { label,setPlan } from './capacity.js'
import { transaction } from './request-data.js'

async function main() {
  const pool = new pg.Pool({connectionString:readConfig().databaseUrl})
  const [command,w,a,b,c,d,...extra] = process.argv.slice(2)
  try {
    if (command === 'workspace' && w && a === undefined)
      return (await pool.query('INSERT INTO workspaces(name) VALUES ($1) RETURNING id',[label(w)])).rows[0].id
    if (command === 'plan' && c && d === undefined) return await setPlan(pool,w,a,b,c)
    if (command === 'scope' && d && !extra.length) return await transaction(pool,async db => {
      if (!(await db.query('SELECT 1 FROM customers WHERE workspace_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE',[w,a])).rowCount)
        throw Error('Aktif müşteri bulunamadı.')
      const {rows:[facility]} = await db.query('INSERT INTO facilities(workspace_id,customer_id,name) VALUES ($1,$2,$3) RETURNING id',[w,a,label(b)])
      await db.query('INSERT INTO facility_products(workspace_id,facility_id,name) VALUES ($1,$2,$3)',[w,facility.id,label(c)])
      await db.query('INSERT INTO reporting_periods(workspace_id,name) SELECT $1,$2 WHERE NOT EXISTS (SELECT 1 FROM reporting_periods WHERE workspace_id=$1 AND name=$2)',[w,label(d)])
      return 'Tesis, ürün ve dönem hazır.'
    })
    throw Error('workspace AD | plan ALAN PLAN LIMIT AKTÖR | scope ALAN MÜŞTERİ TESİS ÜRÜN DÖNEM')
  } finally { await pool.end() }
}
main().then(console.log).catch(error => {
  console.error(error.code && !(error instanceof Error && 'statusCode' in error) ? 'İşlem başarısız. Kimlikleri ve bağlantıyı kontrol edin.' : error.message)
  process.exitCode=1
})
