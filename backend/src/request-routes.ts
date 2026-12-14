import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type pg from 'pg'
import type { Config } from './config.js'
import { normalizeEmail, validEmail, validId } from './credentials.js'
import { issueCode, manageInvitation, producerCookie, producerSession, producerView, verifyCode } from './invitations.js'
import { tokenPattern } from './mail-crypto.js'
import { createDraft, editDraft, istanbulRequestDay, missingRequest, requestDashboard, requestDetail, requestList, requestOptions, RequestError, type Actor, type ItemInput, type RequestInput, type RequestListFilter, type RequestFilters } from './request-data.js'
import { REQUEST_METRICS } from '../../shared/request-metrics.js'

type GetActor = (request: FastifyRequest) => Promise<{ user_id:string; workspace_id:string | null } | undefined>
const uuid = { type:'string', pattern:'^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' }
const items = { type:'array', maxItems:100, items:{ type:'object', required:['name'], properties:{
  name:{ type:'string', minLength:1, maxLength:200, pattern:'\\S' },
  productId:{ anyOf:[uuid,{ type:'null' }] },
} } }
const token = { type:'string', pattern:tokenPattern.source }

export function registerRequestRoutes(app: FastifyInstance, pool: pg.Pool, config: Config, getActor: GetActor, key?: Buffer, now = () => new Date()) {
  async function actor(request: FastifyRequest): Promise<Actor> {
    const session = await getActor(request)
    if (!session) throw new RequestError(401,'session_required','Oturum bulunamadı veya süresi doldu.')
    if (!session.workspace_id) throw new RequestError(409,'workspace_required','Önce çalışma alanı seçin.')
    return { ...session, workspace_id:session.workspace_id }
  }
  function requestId(value: string) {
    if (!validId(value)) throw missingRequest()
    return value
  }
  function emailAddress(value: string) {
    const email = normalizeEmail(value)
    if (!validEmail(email)) throw new RequestError(400,'invalid_email','Geçerli bir üretici e-posta adresi girin.')
    return email
  }
  function configuredKey() {
    if (!key) throw new RequestError(503,'mail_unavailable','E-posta doğrulaması yapılandırılmamış.')
    return key
  }
  app.get<{ Querystring:RequestListFilter }>('/requests', {
    schema:{ querystring:{ type:'object', properties:{
      customer:uuid,period:uuid,status:{ enum:['draft','open','completed'] },page:{ type:'integer',minimum:1,maximum:100000 },
      overdue:{ enum:['true'] },sort:{ enum:['due-asc','due-desc'] },
      metric:{ enum:[...REQUEST_METRICS] },
    } } },
  }, async req => requestList(pool,await actor(req),req.query,istanbulRequestDay(now())))
  app.get<{ Querystring:RequestFilters }>('/dashboard', {
    schema:{ querystring:{ type:'object',properties:{customer:uuid,period:uuid} } },
  }, async req => requestDashboard(pool,await actor(req),req.query,istanbulRequestDay(now())))
  app.get('/request-options', async req => requestOptions(pool,await actor(req)))
  app.get<{ Params:{ id:string } }>('/requests/:id', async req => requestDetail(pool,await actor(req),requestId(req.params.id),istanbulRequestDay(now())))
  app.post<{ Body:RequestInput }>('/requests', {
    schema:{ body:{ type:'object',required:['customerId','facilityId','periodId','dueDate','items'],properties:{
      customerId:uuid,facilityId:uuid,periodId:uuid,dueDate:{ type:'string',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' },items,
    } } },
  }, async (req,reply) => reply.code(201).send(await createDraft(pool,await actor(req),req.body)))
  app.put<{ Params:{ id:string }; Body:{ items:ItemInput[] } }>('/requests/:id/items', {
    schema:{ body:{ type:'object',required:['items'],properties:{ items } } },
  }, async (req,reply) => {
    await editDraft(pool,await actor(req),requestId(req.params.id),req.body.items)
    return reply.code(204).send()
  })
  for (const [path,action] of [['open','open'],['invitation/renew','renew']] as const) {
    app.post<{ Params:{ id:string }; Body:{ email:string } }>('/requests/:id/' + path, {
      schema:{ body:{ type:'object',required:['email'],properties:{ email:{ type:'string',maxLength:254 } } } },
    }, async (req,reply) => {
      await manageInvitation(pool,await actor(req),requestId(req.params.id),action,emailAddress(req.body.email),key)
      return reply.code(204).send()
    })
  }
  app.post<{ Params:{ id:string } }>('/requests/:id/invitation/revoke', async (req,reply) => {
    await manageInvitation(pool,await actor(req),requestId(req.params.id),'revoke','')
    return reply.code(204).send()
  })

  const tokenBody = { body:{ type:'object',required:['token'],properties:{ token } } }
  app.post<{ Body:{ token:string } }>('/producer/view',{ schema:tokenBody },
    req => producerView(pool,req.body.token,producerSession(req)))
  app.post<{ Body:{ token:string } }>('/producer/code',{ schema:tokenBody },async (req,reply) => {
    await issueCode(pool,req.body.token,configuredKey())
    return reply.code(202).send({ status:'queued' })
  })
  app.post<{ Body:{ token:string; code:string } }>('/producer/verify',{
    schema:{ body:{ type:'object',required:['token','code'],properties:{ token,code:{ type:'string',pattern:'^[0-9]{6}$' } } } },
  }, async (req,reply:FastifyReply) => {
    const session = await verifyCode(pool,req.body.token,req.body.code,configuredKey(),producerSession(req))
    if (!session) throw new RequestError(401,'invalid_code','Kod geçersiz veya süresi dolmuş.')
    return reply.setCookie(producerCookie,session.token,{ path:'/api/producer',httpOnly:true,sameSite:'lax',
      secure:config.origin.startsWith('https:'),expires:session.expires }).code(204).send()
  })
}
