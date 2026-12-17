import { randomUUID } from 'node:crypto'
import Fastify, { LogController } from 'fastify'
import pg from 'pg'
import type { Config } from './config.js'
import { registerInternalApi } from './internal-api.js'
import { createScanner } from './clamav.js'
import type { FileServices } from './file-transfer.js'
import { createStorage } from './storage.js'

function defaultFiles(): FileServices | undefined {
  const store = createStorage()
  return store && { store,scan:createScanner() }
}

export function createApp(config: Config, files = defaultFiles(), now?: () => Date) {
  const app = Fastify({
    logger: config.environment !== 'test',
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    trustProxy: config.environment === 'production' ? (_address,hop) => hop === 0 : false,
    logController: new LogController({ disableRequestLogging: true }),
  })
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    connectionTimeoutMillis: 1800,
    query_timeout: 4000,
    statement_timeout: 3500,
    max: 5,
  })
  const readiness = new pg.Pool({
    connectionString:config.databaseUrl, max:1, connectionTimeoutMillis:600, query_timeout:500, statement_timeout:400,
  })
  readiness.on('error', () => app.log.warn('Hazır olma kontrolü bağlantısı kesildi.'))
  pool.on('error', () => app.log.warn('Boştaki PostgreSQL bağlantısı kesildi.'))
  const uploads = new pg.Pool({ connectionString:config.databaseUrl, max:4, connectionTimeoutMillis:1500, statement_timeout:4500 })
  uploads.on('error', () => app.log.warn('Yükleme veritabanı bağlantısı kesildi.'))
  app.addHook('onClose', async () => {
    await Promise.all([pool.end(),uploads.end(),readiness.end()])
    files?.store.close?.()
  })
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id)
    return payload
  })
  app.addHook('onResponse', async (request, reply) => {
    request.log.info({ statusCode: reply.statusCode, elapsedMs: reply.elapsedTime }, 'İstek tamamlandı.')
  })
  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send({ error: { code: 'not_found', message: 'Uç bulunamadı.' }, requestId: request.id })
  })
  app.setErrorHandler((error, request, reply) => {
    const status = error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number'
      ? error.statusCode : 500
    const expected = Number.isInteger(status) && status >= 400 && status < 500
    if (!expected) {
      if (config.environment === 'development' && error instanceof Error) {
        request.log.error({
          method: request.method,
          route: request.routeOptions.url,
          exception: {
            code: 'code' in error && typeof error.code === 'string' ? error.code : undefined,
          },
        }, 'Beklenmeyen istek hatası.')
      } else {
        request.log.error('Beklenmeyen istek hatası.')
      }
    }
    reply.code(expected ? status : 500).send({
      error: expected
        ? { code: 'invalid_request', message: 'İstek işlenemedi.' }
        : { code: 'internal_error', message: 'Sunucu isteği tamamlayamadı.' },
      requestId: request.id,
    })
  })
  app.get('/health', async () => ({ status: 'ok' }))
  app.get('/ready', async (request, reply) => {
    try {
      await readiness.query('SELECT 1')
      return { status: 'ready' }
    } catch {
      return reply.code(503).send({
        error: { code: 'database_unavailable', message: 'Hizmet hazır değil.' },
        requestId: request.id,
      })
    }
  })
  app.register(async scope => registerInternalApi(scope, pool, config, uploads, files, now))
  return app
}
