import { changeCustomer } from './capacity.js'
import { createHash, randomBytes } from 'node:crypto'
import cookie from '@fastify/cookie'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type pg from 'pg'
import type { Config } from './config.js'
import { checkPassword, hashPassword, normalizeEmail, validEmail, validId } from './credentials.js'
import { customerDetail, listCustomers } from './portfolio.js'
import { RequestError } from './request-data.js'
import { registerRequestRoutes } from './request-routes.js'
import { registerFileRoutes } from './file-routes.js'
import { registerDelivery } from './delivery-routes.js'
import type { FileServices } from './file-transfer.js'

const cookieName = 'dosyahat_session'
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const tokenPattern = /^[A-Za-z0-9_-]{43}$/
const cookiePath = '/api'
type Session = { user_id: string; workspace_id: string | null }
type Workspace = { id: string; name: string; role: 'admin' | 'consultant' }
const fail = (request: FastifyRequest, reply: FastifyReply, status: number, code: string, message: string) =>
  reply.code(status).send({ error: { code, message }, requestId: request.id })
const unauthorized = (request: FastifyRequest, reply: FastifyReply) =>
  fail(request, reply, 401, 'session_required', 'Oturum bulunamadı veya süresi doldu.')

function sessionDigest(request: FastifyRequest) {
  const token = request.cookies[cookieName]
  return token && tokenPattern.test(token) ? digest(token) : null
}

export async function registerInternalApi(app: FastifyInstance, pool: pg.Pool, config: Config, uploads: pg.Pool, files?: FileServices, now?: () => Date) {
  await app.register(cookie)
  const cookieOptions = { path: cookiePath, httpOnly: true, sameSite: 'lax' as const, secure: config.origin.startsWith('https:') }
  const dummyHash = await hashPassword(randomBytes(32).toString('hex'))

  async function readSession(request: FastifyRequest) {
    const token = sessionDigest(request)
    if (!token) return undefined
    const { rows } = await pool.query<Session>(`
      UPDATE internal_sessions SET last_used_at = now()
      WHERE token_digest = $1 AND expires_at > now() AND last_used_at > now() - interval '2 hours'
      RETURNING user_id, workspace_id
    `, [token])
    return rows[0]
  }
  async function workspaces(userId: string) {
    const { rows } = await pool.query<Workspace>(`
      SELECT w.id, w.name, m.role FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
      WHERE m.user_id = $1 ORDER BY w.name, w.id
    `, [userId])
    return rows
  }
  async function sessionView(session: Session) {
    const available = await workspaces(session.user_id)
    return { activeWorkspace: available.find(entry => entry.id === session.workspace_id) ?? null, workspaces: available }
  }

  await app.register(async routes => {
    routes.setErrorHandler((error, request, reply) => {
      if (error instanceof RequestError) return fail(request,reply,error.statusCode,error.code,error.message)
      throw error
    })
    routes.addHook('onRequest', async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && request.headers.origin !== config.origin) {
        return fail(request, reply, 403, 'origin_denied', 'İstek kaynağına izin verilmiyor.')
      }
    })
    routes.post<{ Body: { email: string; password: string } }>('/session/login', {
      schema: { body: { type: 'object', required: ['email', 'password'], properties: {
        email: { type: 'string', maxLength: 254 }, password: { type: 'string', maxLength: 128 },
      } } },
    }, async (request, reply) => {
      const email = normalizeEmail(request.body.email)
      const { password } = request.body
      // Persist counters across API restarts. Stable key order serializes overlapping requests.
      await pool.query('DELETE FROM login_attempts WHERE reset_at <= now()')
      const keys = [digest('account:' + email), digest('ip:' + request.ip)].sort()
      const counts = await pool.query<{ key: string; attempts: number }>(`
        INSERT INTO login_attempts (key, attempts, reset_at)
        SELECT key, 1, now() + interval '15 minutes' FROM unnest($1::text[]) AS key ORDER BY key
        ON CONFLICT (key) DO UPDATE SET
          attempts = CASE WHEN login_attempts.reset_at <= now() THEN 1 ELSE least(login_attempts.attempts + 1, 31) END,
          reset_at = CASE WHEN login_attempts.reset_at <= now() THEN excluded.reset_at ELSE login_attempts.reset_at END
        RETURNING key, attempts
      `, [keys])
      if (counts.rows.some(row => row.attempts > (row.key === digest('account:' + email) ? 5 : 30))) {
        return fail(request, reply, 429, 'login_limited', 'Çok fazla giriş denemesi. Daha sonra tekrar deneyin.')
      }
      const result = await pool.query<{ id: string; password_hash: string | null }>(
        'SELECT id, password_hash FROM users WHERE lower(btrim(email)) = $1', [email],
      )
      const user = result.rows[0]
      const matches = await checkPassword(user?.password_hash ?? dummyHash, password)
      if (!validEmail(email) || password === '246810' || !user?.password_hash || !matches) {
        return fail(request, reply, 401, 'invalid_credentials', 'E-posta veya parola hatalı.')
      }
      const token = randomBytes(32).toString('base64url')
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const previous = sessionDigest(request)
        if (previous) await client.query('DELETE FROM internal_sessions WHERE token_digest = $1', [previous])
        await client.query('DELETE FROM internal_sessions WHERE expires_at <= now()')
        await client.query(`
          INSERT INTO internal_sessions (token_digest, user_id, workspace_id)
          SELECT $1, $2, CASE WHEN count(*) = 1 THEN (array_agg(workspace_id))[1] END
          FROM memberships WHERE user_id = $2
        `, [digest(token), user.id])
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      } finally {
        client.release()
      }
      return reply.setCookie(cookieName, token, { ...cookieOptions, maxAge: 12 * 3600 }).code(204).send()
    })
    routes.get('/session', async (request, reply) => {
      const session = await readSession(request)
      return session ? sessionView(session) : unauthorized(request, reply)
    })
    routes.post('/session/logout', async (request, reply) => {
      const token = sessionDigest(request)
      if (token) await pool.query('DELETE FROM internal_sessions WHERE token_digest = $1', [token])
      return reply.clearCookie(cookieName, cookieOptions).code(204).send()
    })
    routes.get('/workspaces', async (request, reply) => {
      const session = await readSession(request)
      return session ? { workspaces: await workspaces(session.user_id) } : unauthorized(request, reply)
    })
    routes.put<{ Body: { workspaceId: string } }>('/session/workspace', {
      schema: { body: { type: 'object', required: ['workspaceId'], properties: { workspaceId: { type: 'string', maxLength: 36 } } } },
    }, async (request, reply) => {
      const session = await readSession(request)
      if (!session) return unauthorized(request, reply)
      const workspace = request.body.workspaceId
      const selected = validId(workspace) && await pool.query<Session>(`
        UPDATE internal_sessions s SET workspace_id = m.workspace_id
        FROM memberships m WHERE s.token_digest = $1 AND m.user_id = s.user_id AND m.workspace_id = $2
          AND s.expires_at > now() AND s.last_used_at > now() - interval '2 hours'
        RETURNING s.user_id, s.workspace_id
      `, [sessionDigest(request), workspace])
      if (!selected || !selected.rows[0]) return fail(request, reply, 404, 'workspace_unavailable', 'Çalışma alanı kullanılamıyor.')
      return sessionView(selected.rows[0])
    })
    routes.get<{ Querystring: { search?: string; page?: number } }>('/customers', {
      schema: { querystring: { type: 'object', properties: {
        search: { type: 'string', maxLength: 120 }, page: { type: 'integer', minimum: 1, maximum: 100000 },
      } } },
    }, async (request, reply) => {
      const session = await readSession(request)
      if (!session) return unauthorized(request, reply)
      if (!session.workspace_id) return fail(request, reply, 409, 'workspace_required', 'Önce çalışma alanı seçin.')
      return listCustomers(pool, session.user_id, session.workspace_id, request.query.search?.trim() ?? '', ((request.query.page ?? 1) - 1) * 25)
    })
    routes.get<{ Params: { id: string } }>('/customers/:id', async (request, reply) => {
      const session = await readSession(request)
      if (!session) return unauthorized(request, reply)
      if (session.workspace_id && validId(request.params.id)) {
        const result = await customerDetail(pool, session.user_id, session.workspace_id, request.params.id)
        if (result) return result
      }
      return fail(request, reply, 404, 'customer_not_found', 'Müşteri bulunamadı.')
    })
    for (const action of ['create','archive','activate'] as const) {
      routes.post<{ Params:{id:string}; Body:{name?:string} }>(
        action === 'create' ? '/customers' : '/customers/:id/'+action, async (request,reply) => {
          const session = await readSession(request)
          if (!session) return unauthorized(request,reply)
          if (!session.workspace_id) return fail(request,reply,409,'workspace_required','Önce çalışma alanı seçin.')
          const result = await changeCustomer(pool,{...session,workspace_id:session.workspace_id},action,
            action === 'create' ? request.body?.name : request.params.id)
          return reply.code(action === 'create' ? 201 : 200).send(result)
        })
    }
    registerRequestRoutes(routes,pool,config,readSession,config.mailPayloadKey,now)
    registerFileRoutes(routes,pool,uploads,readSession,files)
    registerDelivery(routes,pool,uploads,config,readSession,files?.store)
  }, { prefix: '/api' })
}
