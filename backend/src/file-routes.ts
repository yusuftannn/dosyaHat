import { Readable } from 'node:stream'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type pg from 'pg'
import { validId } from './credentials.js'
import { openDownload, saveUpload, tooLarge, type FileServices } from './file-transfer.js'
import { producerSession } from './invitations.js'
import { tokenPattern } from './mail-crypto.js'
import { missingRequest, RequestError } from './request-data.js'
import { storageUnavailable } from './storage.js'
import { MAX_FILE_BYTES } from '../../shared/file-policy.js'

type GetActor = (request: FastifyRequest) => Promise<{ user_id:string; workspace_id:string | null } | undefined>

export function sendAttachment(reply:FastifyReply,file:{ name:string; type:string; body:Readable }) {
  const encoded = encodeURIComponent(file.name).replace(/['()*]/g,char => '%' + char.charCodeAt(0).toString(16).toUpperCase())
  const extension = /\.(pdf|xlsx|csv)$/i.exec(file.name)?.[0] ?? ''
  return reply.header('X-Content-Type-Options','nosniff')
    .header('Content-Disposition',`attachment; filename="belge${extension}"; filename*=UTF-8''${encoded}`)
    .type(file.type).send(file.body)
}

export function registerFileRoutes(app: FastifyInstance,pool: pg.Pool,uploads: pg.Pool,getActor: GetActor,services?: FileServices) {
  app.addContentTypeParser('application/octet-stream',(_req,stream,done) => done(null,stream))
  app.post<{ Params:{ itemId:string }; Body:Readable }>('/producer/items/:itemId/upload',async (req,reply) => {
    try {
      const session = producerSession(req)
      if (!session) throw new RequestError(401,'producer_session_required','Yüklemek için e-posta doğrulaması yapın.')
      const token = req.headers['x-invite-token']
      const attempt = req.headers['x-upload-attempt']
      const encoded = req.headers['x-file-name']
      if (typeof token !== 'string' || !tokenPattern.test(token) || !validId(req.params.itemId) ||
          typeof attempt !== 'string' || !validId(attempt) || typeof encoded !== 'string' || encoded.length > 3000 ||
          !(req.body instanceof Readable)) {
        throw new RequestError(400,'invalid_upload','Yükleme bilgileri geçersiz. Dosyayı yeniden seçin.')
      }
      let name: string
      try { name = decodeURIComponent(encoded) } catch {
        throw new RequestError(400,'invalid_upload','Dosya adı geçersiz.')
      }
      const size = req.headers['content-length'] === undefined ? undefined : Number(req.headers['content-length'])
      if (size !== undefined && size > MAX_FILE_BYTES) throw tooLarge()
      if (!services) throw storageUnavailable()
      return await saveUpload(pool,uploads,services,{ token,session,item:req.params.itemId,attempt,name,body:req.body,size })
    } catch (error) {
      if (!req.raw.complete) reply.header('Connection','close')
      throw error
    }
  })

  app.get<{ Params:{ requestId:string; versionId:string } }>('/requests/:requestId/versions/:versionId/download',{
    exposeHeadRoute:false,
  },async (req,reply) => {
    const session = await getActor(req)
    if (!session) throw new RequestError(401,'session_required','Oturum bulunamadı veya süresi doldu.')
    if (!session.workspace_id || !validId(req.params.requestId) || !validId(req.params.versionId)) throw missingRequest()
    if (!services) throw storageUnavailable()
    const file = await openDownload(pool,services.store,{ ...session,workspace_id:session.workspace_id },req.params.requestId,req.params.versionId)
    return sendAttachment(reply,file)
  })
}
