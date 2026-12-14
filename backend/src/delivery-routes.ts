import type { FastifyInstance,FastifyRequest } from 'fastify'
import type pg from 'pg'
import type { Config } from './config.js'
import { normalizeEmail,validEmail,validId } from './credentials.js'
import { listDelivery,publish,recipientDownload,recipientView,revoke,saveDraft,type Draft } from './delivery.js'
import { sendAttachment } from './file-routes.js'
import { issueCode,recipientCookie,verifyCode } from './invitations.js'
import { tokenPattern } from './mail-crypto.js'
import { missingRequest,RequestError,type Actor } from './request-data.js'
import { decideVersion } from './reviews.js'
import { storageUnavailable,type Storage } from './storage.js'
import { MAX_REVIEW_REASON } from '../../shared/review-policy.js'

type ReadSession = (req:FastifyRequest)=>Promise<{user_id:string;workspace_id:string|null}|undefined>
type Params = { requestId:string; packageId:string; itemId:string }
const uuid = { type:'string',pattern:'^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' }
const token = { type:'string',pattern:tokenPattern.source }
const draftBody = { type:'object',required:['title','language','email','items'],properties:{
  title:{type:'string',maxLength:200},language:{enum:['en','tr']},email:{type:'string',maxLength:254},
  items:{type:'array',maxItems:100,items:{type:'object',required:['itemId','versionId','displayName'],properties:{
    itemId:uuid,versionId:uuid,displayName:{type:'string',maxLength:200},
  }}},
} }
const tokenBody = { body:{type:'object',required:['token'],properties:{token}} }

export function registerDelivery(app:FastifyInstance,pool:pg.Pool,mutations:pg.Pool,config:Config,session:ReadSession,store?:Storage) {
  async function actor(req:FastifyRequest):Promise<Actor> {
    const user = await session(req)
    if (!user) throw new RequestError(401,'session_required','Oturum bulunamadı veya süresi doldu.')
    if (!user.workspace_id) throw missingRequest()
    return { user_id:user.user_id,workspace_id:user.workspace_id }
  }
  function id(value:string) {
    if (!validId(value)) throw missingRequest()
    return value
  }
  function readCookie(req:FastifyRequest) {
    const value = req.cookies[recipientCookie]
    return value && tokenPattern.test(value) ? value : undefined
  }
  function key() {
    if (!config.mailPayloadKey) throw new RequestError(503,'mail_unavailable','E-posta doğrulaması yapılandırılmamış.')
    return config.mailPayloadKey
  }
  app.post<{Params:Params;Body:{versionId:string;decision:'accepted'|'revision_requested';reason?:string}}>(
    '/requests/:requestId/items/:itemId/review',{
      schema:{body:{type:'object',required:['versionId','decision'],properties:{
        versionId:uuid,decision:{enum:['accepted','revision_requested']},reason:{type:'string',maxLength:MAX_REVIEW_REASON},
      }}},
    },async(req,reply)=>{
      await decideVersion(mutations,await actor(req),id(req.params.requestId),id(req.params.itemId),req.body.versionId,req.body.decision,req.body.reason)
      return reply.code(204).send()
    })
  const base = '/requests/:requestId/packages'
  app.get<{Params:Params}>(base,async req=>listDelivery(pool,await actor(req),id(req.params.requestId)))
  for (const method of ['POST','PUT'] as const) {
    app.route<{Params:Params;Body:Draft}>({method,url:method==='POST'?base:base+'/:packageId',schema:{body:draftBody},
      async handler(req,reply) {
        const user = await actor(req)
        const email = normalizeEmail(req.body.email)
        if (!validEmail(email)) throw new RequestError(400,'invalid_email','Geçerli bir alıcı e-posta adresi girin.')
        const result = await saveDraft(mutations,user,id(req.params.requestId),{...req.body,email},method==='PUT'?id(req.params.packageId):undefined)
        return reply.code(method==='POST'?201:200).send(result)
      },
    })
  }
  app.post<{Params:Params}>(base+'/:packageId/publish',async(req,reply)=>{
    await publish(mutations,await actor(req),id(req.params.requestId),id(req.params.packageId),key(),store)
    return reply.code(204).send()
  })
  app.post<{Params:Params}>(base+'/:packageId/revoke',async(req,reply)=>{
    await revoke(mutations,await actor(req),id(req.params.requestId),id(req.params.packageId))
    return reply.code(204).send()
  })
  app.post<{Body:{token:string}}>('/recipient/view',{schema:tokenBody},req=>recipientView(pool,req.body.token,readCookie(req)))
  app.post<{Body:{token:string}}>('/recipient/code',{schema:tokenBody},async(req,reply)=>{
    await issueCode(pool,req.body.token,key(),'recipient')
    return reply.code(202).send({status:'queued'})
  })
  app.post<{Body:{token:string;code:string}}>('/recipient/verify',{schema:{body:{
    type:'object',required:['token','code'],properties:{token,code:{type:'string',pattern:'^[0-9]{6}$'}},
  }}},async(req,reply)=>{
    const result = await verifyCode(pool,req.body.token,req.body.code,key(),readCookie(req),'recipient')
    if (!result) throw new RequestError(401,'invalid_code','Kod geçersiz veya süresi dolmuş.')
    return reply.setCookie(recipientCookie,result.token,{path:'/api/recipient',httpOnly:true,sameSite:'lax',
      secure:config.origin.startsWith('https:'),expires:result.expires}).code(204).send()
  })
  app.post<{Params:Params;Body:{token:string}}>('/recipient/items/:itemId/download',{schema:tokenBody},async(req,reply)=>{
    const current = readCookie(req)
    if (!current) throw new RequestError(401,'recipient_session_required','Önce e-posta doğrulaması yapın.')
    if (!store) throw storageUnavailable()
    return sendAttachment(reply,await recipientDownload(pool,store,req.body.token,current,id(req.params.itemId)))
  })
}
