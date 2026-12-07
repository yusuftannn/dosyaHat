import pg from 'pg'
import { readConfig } from './config.js'
import { hashPassword, normalizeEmail, validEmail, validId, validPassword } from './credentials.js'

async function run() {
  const [rawEmail, workspace, role, customer, ...extra] = process.argv.slice(2)
  const email = normalizeEmail(rawEmail ?? '')
  if (!validEmail(email) || !workspace || !validId(workspace) || !['admin', 'consultant'].includes(role)
      || (customer && (role !== 'consultant' || !validId(customer))) || extra.length) {
    throw new Error('Kullanım: account:prepare -- e-posta çalışma-alanı-uuid admin|consultant [müşteri-uuid]')
  }
  const config = readConfig()
  const client = new pg.Client({ connectionString: config.databaseUrl, connectionTimeoutMillis: 3000 })
  try {
    await client.connect()
    await client.query('BEGIN')
    await client.query('INSERT INTO users (email) VALUES ($1) ON CONFLICT DO NOTHING', [email])
    const { rows: [user] } = await client.query<{ id: string; password_hash: string | null }>(
      'SELECT id, password_hash FROM users WHERE lower(btrim(email)) = $1 FOR UPDATE', [email],
    )
    if (!user.password_hash) {
      const password = process.env.DOSYAHAT_ACCOUNT_PASSWORD
      if (!password || !validPassword(password)) {
        await client.query('ROLLBACK')
        console.error('Yeni giriş hesabı için DOSYAHAT_ACCOUNT_PASSWORD 12–128 karakter olmalıdır.')
        process.exitCode = 1
        return
      }
      await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [await hashPassword(password), user.id])
    }
    await client.query('INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [workspace, user.id, role])
    const membership = await client.query('SELECT 1 FROM memberships WHERE workspace_id = $1 AND user_id = $2 AND role = $3',
      [workspace, user.id, role])
    if (!membership.rowCount) {
      await client.query('ROLLBACK')
      console.error('Mevcut üyeliğin rolü farklı. Hesap kurulumu rolü değiştirmedi.')
      process.exitCode = 1
      return
    }
    if (customer) {
      await client.query('INSERT INTO customer_assignments (workspace_id, customer_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [workspace, customer, user.id])
    }
    await client.query('COMMIT')
    console.log(user.password_hash ? 'Üyelik hazır. Mevcut parola korundu.' : 'Pilot giriş hesabı ve üyelik hazır.')
  } catch {
    await client.query('ROLLBACK').catch(() => {})
    throw new Error('Hesap kurulamadı. Bağlantıyı, çalışma alanını ve müşteri atamasını kontrol edin.')
  } finally {
    await client.end()
  }
}
run().catch((error: Error) => {
  console.error(error.message)
  process.exitCode = 1
})
