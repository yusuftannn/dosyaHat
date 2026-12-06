export interface Config {
  databaseUrl: string
  host: string
  port: number
  environment: 'development' | 'test' | 'production'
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
  return { databaseUrl, port, host, environment }
}
