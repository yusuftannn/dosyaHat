import { setTimeout as delay } from 'node:timers/promises'
import nodemailer from 'nodemailer'
import pg from 'pg'
import { readConfig } from './config.js'
import { deliverNext, scheduleReminders } from './mail-outbox.js'
import { cleanupUploads } from './file-transfer.js'
import { createStorage } from './storage.js'

async function main() {
  const config = readConfig()
  const key = config.mailPayloadKey
  if (!key) throw Error('E-posta çalışanı MAIL_PAYLOAD_KEY gerektirir.')
  const host = process.env.SMTP_HOST ?? '127.0.0.1'
  const port = Number(process.env.SMTP_PORT ?? '1025')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('SMTP_PORT geçersiz.')
  const transport = nodemailer.createTransport({ host,port,secure:port===465,
    requireTLS:config.environment==='production' && port!==465,
    auth:process.env.SMTP_USER ? {user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD} : undefined,
    connectionTimeout:3000,greetingTimeout:3000,socketTimeout:4000 })
  const pool = new pg.Pool({ connectionString:config.databaseUrl,connectionTimeoutMillis:1000,max:2 })
  const store = createStorage()
  pool.on('error',() => console.warn('E-posta çalışanının DB bağlantısı kesildi.'))
  let stopping = false
  const stop = () => { stopping = true }
  process.once('SIGTERM',stop)
  process.once('SIGINT',stop)
  let nextSchedule = 0
  try {
    while (!stopping) {
      try {
        if (Date.now() >= nextSchedule) {
          await scheduleReminders(pool)
          nextSchedule = Date.now() + 60_000
          if (store) await cleanupUploads(pool,store).catch(() => console.warn('Depolama temizliği daha sonra tekrar denenecek.'))
        }
        const processed = await deliverNext(pool,key,config.origin,async mail => {
          const result = await transport.sendMail({ from:process.env.SMTP_FROM ?? 'DosyaHat <dosyahat@example.invalid>',...mail })
          if (!result.accepted.length) throw Error()
        })
        if (!processed) await delay(1500)
      } catch {
        console.warn('E-posta kuyruğu geçici olarak işlenemedi.')
        await delay(3000)
      }
    }
  } finally {
    transport.close()
    store?.close()
    await pool.end()
  }
}
main().catch((error: Error) => {
  console.error(error.message)
  process.exitCode = 1
})
