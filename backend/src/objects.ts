import { createHash } from 'node:crypto'
import { createReadStream,createWriteStream } from 'node:fs'
import { readFile,writeFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { isDeepStrictEqual } from 'node:util'
import pg from 'pg'
import { readConfig } from './config.js'
import { createStorage } from './storage.js'

async function main() {
  const mode = process.argv[2]
  const store = createStorage()
  if (!store || !['backup','restore','verify'].includes(mode)) throw Error('S3 ve backup|restore|verify gerekli.')
  const db = new pg.Client({connectionString:readConfig().databaseUrl})
  try {
    await db.connect()
    const {rows} = await db.query(`SELECT workspace_id,request_id,item_id,id,object_key,size_bytes,content_sha256
      FROM file_versions ORDER BY workspace_id,id`)
    if (mode !== 'backup' && !isDeepStrictEqual(rows,JSON.parse(await readFile('/set/manifest.json','utf8'))))
      throw Error('Veritabanı ve manifest farklı.')
    for (const row of rows) {
      const file = '/set/'+row.workspace_id+'-'+row.id
      const check = async (stream:NodeJS.ReadableStream) => {
        const hash = createHash('sha256')
        let bytes = 0
        for await (const chunk of stream) {
          hash.update(chunk)
          bytes += chunk.length
        }
        if (bytes !== row.size_bytes || hash.digest('hex') !== row.content_sha256)
          throw Error('Sürüm doğrulanamadı: '+row.id)
      }
      if (mode === 'backup') await pipeline(await store.get(row.object_key),createWriteStream(file,{flags:'wx'}))
      await check(createReadStream(file))
      if (mode === 'restore') await store.put(row.object_key,file,row.size_bytes)
      if (mode !== 'backup') await check(await store.get(row.object_key))
    }
    if (mode === 'backup') await writeFile('/set/manifest.json',JSON.stringify(rows),{flag:'wx'})
    console.log(rows.length+' sürüm doğrulandı.')
  } finally { await db.end();store.close() }
}
main().catch(error=>{console.error(error.message);process.exitCode=1})
