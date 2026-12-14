import { createReadStream } from 'node:fs'
import type { Readable } from 'node:stream'
import { CopyObjectCommand, CreateBucketCommand, DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { RequestError } from './request-data.js'

export interface Storage {
  put(key: string, path: string, size: number): Promise<void>
  promote(staging: string, key: string): Promise<void>
  get(key: string): Promise<Readable>
  check?(key: string): Promise<void>
  remove(key: string): Promise<void>
  close?(): void
}
export const storageUnavailable = () => new RequestError(503,'storage_unavailable','Dosya deposuna ulaşılamıyor. Daha sonra tekrar deneyin.')
export const fileUnavailable = () => new RequestError(404,'file_unavailable','Dosya depoda bulunamadı.')
export const objectKeys = (id: string) => ({ staging:'staging/' + id, permanent:'versions/' + id })

export function createStorage(env = process.env) {
  const endpoint = env.S3_ENDPOINT
  const bucket = env.S3_BUCKET
  const accessKeyId = env.S3_ACCESS_KEY_ID
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return undefined
  const client = new S3Client({
    endpoint,region:env.S3_REGION ?? 'us-east-1',forcePathStyle:env.S3_FORCE_PATH_STYLE !== 'false',
    credentials:{ accessKeyId,secretAccessKey },maxAttempts:1,requestChecksumCalculation:'WHEN_REQUIRED',
    responseChecksumValidation:'WHEN_REQUIRED',
  })
  const timeout = () => ({ abortSignal:AbortSignal.timeout(20_000) })
  return {
    async put(key: string,path: string,size: number) {
      const body = createReadStream(path)
      try { await client.send(new PutObjectCommand({ Bucket:bucket,Key:key,ContentLength:size,Body:body }),timeout()) }
      catch { throw storageUnavailable() }
      finally { body.destroy() }
    },
    async promote(staging: string,key: string) {
      try {
        await client.send(new CopyObjectCommand({ Bucket:bucket,Key:key,CopySource:bucket + '/' + staging }),timeout())
      } catch { throw storageUnavailable() }
    },
    async get(key: string) {
      try {
        const result = await client.send(new GetObjectCommand({ Bucket:bucket,Key:key }),timeout())
        if (!result.Body) throw fileUnavailable()
        return result.Body as Readable
      } catch (error) {
        if (error instanceof RequestError || ['NoSuchKey','NotFound'].includes((error as Error).name)) throw fileUnavailable()
        throw storageUnavailable()
      }
    },
    async check(key:string) {
      try { await client.send(new HeadObjectCommand({ Bucket:bucket,Key:key }),timeout()) }
      catch (error) {
        if ((error as { $metadata?:{httpStatusCode?:number} }).$metadata?.httpStatusCode === 404) throw fileUnavailable()
        throw storageUnavailable()
      }
    },
    async remove(key: string) {
      try { await client.send(new DeleteObjectCommand({ Bucket:bucket,Key:key }),timeout()) }
      catch { throw storageUnavailable() }
    },
    async ensureBucket() {
      try {
        await client.send(new HeadBucketCommand({ Bucket:bucket }),timeout())
      } catch (error) {
        if ((error as { $metadata?: { httpStatusCode?:number } }).$metadata?.httpStatusCode !== 404) throw storageUnavailable()
        try { await client.send(new CreateBucketCommand({ Bucket:bucket }),timeout()) }
        catch (error) {
          if ((error as Error).name !== 'BucketAlreadyOwnedByYou') throw storageUnavailable()
        }
      }
    },
    close() { client.destroy() },
  } satisfies Storage & { ensureBucket():Promise<void> }
}
