import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'

export const opaqueToken = () => randomBytes(32).toString('base64url')
export const tokenDigest = (token: string) => createHash('sha256').update(token).digest('hex')
export const tokenPattern = /^[A-Za-z0-9_-]{43}$/

export function mailKey(env = process.env) {
  const value = env.MAIL_PAYLOAD_KEY
  if (!value) return undefined
  if (!/^[0-9a-f]{64}$/i.test(value)) throw Error('MAIL_PAYLOAD_KEY 64 onaltılık karakter olmalıdır.')
  return Buffer.from(value, 'hex')
}

export function codeDigest(key: Buffer, challenge: string, code: string) {
  return createHmac('sha256', key).update('producer-code:' + challenge + ':' + code).digest()
}

export function seal(key: Buffer, job: string, value: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(job))
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
}

export function unseal(key: Buffer, job: string, payload: string) {
  const bytes = Buffer.from(payload, 'base64url')
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)).setAAD(Buffer.from(job))
  decipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
}
