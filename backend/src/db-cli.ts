import pg from 'pg'
import { migrate, seed } from './database.js'
import { readConfig } from './config.js'

async function run() {
  const action = process.argv[2]
  if (action !== 'migrate' && action !== 'seed') throw new Error('migrate veya seed komutunu seçin.')
  const config = readConfig()
  if (action === 'seed' && config.environment === 'production') throw new Error('Seed production ortamında çalıştırılamaz.')
  try {
    if (action === 'migrate') await migrate(config.databaseUrl)
    else {
      const client = new pg.Client({ connectionString: config.databaseUrl, connectionTimeoutMillis: 3000 })
      try {
        await client.connect()
        await seed(client)
      } finally {
        await client.end()
      }
    }
    console.log(action === 'migrate' ? 'Migration tamamlandı.' : 'Pilot seed tamamlandı.')
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    if (code === 'P4001') throw new Error('Normalleştirilmiş e-posta çakışması var. Hesapları inceleyip çakışmayı giderin ve migration işlemini yeniden çalıştırın.')
    const detail = typeof code === 'string' && /^[A-Z0-9_]{1,24}$/.test(code) ? ' (' + code + ')' : ''
    throw new Error(`Veritabanı işlemi tamamlanamadı${detail}. Bağlantıyı ve migration durumunu kontrol edin.`)
  }
}

run().catch((error: Error) => {
  console.error(error.message)
  process.exitCode = 1
})
