import { mailKey } from './mail-crypto.js'

export interface Config {
  databaseUrl: string
  host: string
  port: number
  environment: 'development' | 'test' | 'production'
  origin: string
  mailPayloadKey?: Buffer
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const environment = env.NODE_ENV ?? 'development'
  if (environment !== 'development' && environment !== 'test' && environment !== 'production') {
    throw new Error('NODE_ENV development, test veya production olmalıdır.')
  }
  const databaseUrl = env.DATABASE_URL
  if (typeof databaseUrl !== 'string') throw new Error('DATABASE_URL zorunludur.')
  try {
    const url = new URL(databaseUrl)
    if (!['postgresql:', 'postgres:'].includes(url.protocol) || !url.hostname ||
        !url.pathname.slice(1) || (url.port && (+url.port < 1 || +url.port > 65535))) throw new Error()
    decodeURIComponent(url.username)
    decodeURIComponent(url.password)
    decodeURIComponent(url.pathname)
  } catch {
    throw new Error('DATABASE_URL geçerli bir PostgreSQL bağlantı adresi olmalıdır.')
  }
  const rawPort = env.API_PORT ?? '3001'
  const port = Number(rawPort)
  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535) throw new Error('API_PORT 1–65535 arasında bir tam sayı olmalıdır.')
  const host = env.API_HOST ?? '127.0.0.1'
  if (!host.trim() || /\s/.test(host)) throw new Error('API_HOST boş olamaz veya boşluk içeremez.')
  const rawOrigin = env.APP_ORIGIN ?? (environment === 'production' ? '' : 'http://localhost:5173')
  let origin: string
  try {
    const url = new URL(rawOrigin)
    const localHttp = environment !== 'production' && url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if ((url.protocol !== 'https:' && !localHttp) || url.origin !== rawOrigin) throw new Error()
    origin = url.origin
  } catch {
    throw new Error('APP_ORIGIN geçerli bir HTTPS origin olmalıdır. Yerel geliştirmede loopback HTTP kullanılabilir.')
  }
  if (environment === 'production') {
    for (const key of ['MAIL_PAYLOAD_KEY','SMTP_HOST','SMTP_PORT','SMTP_USER','SMTP_PASSWORD','SMTP_FROM',
      'S3_ENDPOINT','S3_BUCKET','S3_ACCESS_KEY_ID','S3_SECRET_ACCESS_KEY','CLAMD_HOST']) {
      if (!env[key]?.trim()) throw Error(key+' üretimde zorunludur.')
    }
    if (!['465','587'].includes(env.SMTP_PORT!)) throw Error('SMTP_PORT 465 veya 587 olmalıdır.')
  }
  return { databaseUrl, port, host, environment, origin, mailPayloadKey:mailKey(env) }
}
