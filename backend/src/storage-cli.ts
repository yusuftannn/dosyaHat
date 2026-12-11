import pg from 'pg'
import { readConfig } from './config.js'
import { cleanupUploads } from './file-transfer.js'
import { createStorage } from './storage.js'

async function main() {
  const store = createStorage()
  if (!store) throw Error('S3 ayarları eksik.')
  try {
    if (process.argv[2] === 'init') await store.ensureBucket()
    else if (process.argv[2] === 'cleanup') {
      const pool = new pg.Pool({ connectionString:readConfig().databaseUrl,max:1 })
      try { await cleanupUploads(pool,store,100) } finally { await pool.end() }
    } else throw Error('init veya cleanup işlemini seçin.')
    console.log('Depolama işlemi tamamlandı.')
  } finally { store.close() }
}

main().catch(() => { console.error('Depolama işlemi tamamlanamadı. Yapılandırmayı ve servis durumunu kontrol edin.'); process.exitCode = 1 })
