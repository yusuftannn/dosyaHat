import { createReadStream } from 'node:fs'
import { createConnection } from 'node:net'
import { pipeline } from 'node:stream/promises'
import { RequestError } from './request-data.js'

export type Scanner = (path: string) => Promise<void>
const unavailable = () => new RequestError(503,'scanner_unavailable','Dosya tarayıcısı hazır değil. Daha sonra tekrar deneyin.')

export function createScanner(env = process.env): Scanner {
  const host = env.CLAMD_HOST
  const port = Number(env.CLAMD_PORT ?? '3310')
  return async path => {
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) throw unavailable()
    const signal = AbortSignal.timeout(45_000)
    const socket = createConnection({ host,port,signal })
    try {
      const response = new Promise<string>((resolve,reject) => {
        let result = ''
        socket.on('data',chunk => {
          result += chunk.toString('utf8')
          if (result.length > 1024) reject(unavailable())
          else if (result.includes('\0')) resolve(result.split('\0')[0])
        })
        socket.on('error',reject)
        socket.on('close',() => reject(unavailable()))
      })
      async function* packets() {
        yield Buffer.from('zINSTREAM\0')
        for await (const chunk of createReadStream(path,{ highWaterMark:64 * 1024,signal })) {
          const header = Buffer.alloc(4)
          header.writeUInt32BE(chunk.length)
          yield header
          yield chunk
        }
        yield Buffer.alloc(4)
      }
      const [verdict] = await Promise.all([response,pipeline(packets(),socket,{ signal,end:false })])
      if (/^stream: .+ FOUND$/.test(verdict)) throw new RequestError(422,'malware_detected','Dosya zararlı içerik taramasından geçemedi.')
      if (verdict !== 'stream: OK') throw unavailable()
    } catch (error) {
      if (error instanceof RequestError) throw error
      throw unavailable()
    } finally { socket.destroy() }
  }
}
