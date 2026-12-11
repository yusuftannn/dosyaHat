import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { posix } from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { parse } from 'csv-parse'
import { SaxesParser } from 'saxes'
import yauzl from 'yauzl'
import { RequestError } from './request-data.js'

const run = promisify(execFile)
const invalidFormat = () => new RequestError(415,'invalid_file_format','Dosya içeriği geçerli bir PDF, XLSX veya CSV biçiminde değil.')
const mime = { pdf:'application/pdf',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',csv:'text/csv' }

export function fileName(value: string) {
  const name = value
  if (name.length > 240 || /[\\/\u0000-\u001f\u007f]/.test(name)) throw invalidFormat()
  const type = /\.(pdf|xlsx|csv)$/i.exec(name)?.[1]?.toLowerCase() as keyof typeof mime | undefined
  if (!type || name.length <= type.length + 1) throw invalidFormat()
  return { name,type,mime:mime[type] }
}

async function pdf(path: string) {
  const file = await open(path,'r')
  try {
    const header = Buffer.alloc(8)
    await file.read(header)
    if (!/^%PDF-\d\.\d$/.test(header.toString('ascii'))) throw invalidFormat()
  } finally { await file.close() }
  try {
    await run(process.env.QPDF_BIN ?? 'qpdf',['--check',path],{ timeout:12_000,maxBuffer:32_768,windowsHide:true })
  } catch (error) {
    if (typeof (error as { code?:unknown }).code === 'number') throw invalidFormat()
    throw new RequestError(503,'validator_unavailable','PDF doğrulaması hazır değil. Daha sonra tekrar deneyin.')
  }
}

async function csv(path: string) {
  let records = 0
  const decoder = new TextDecoder('utf-8',{ fatal:true })
  function checked(text: string) {
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw invalidFormat()
    return text
  }
  const utf8 = new Transform({
    transform(chunk: Buffer,_encoding,done) {
      try { done(null,checked(decoder.decode(chunk,{ stream:true }))) } catch { done(invalidFormat()) }
    },
    flush(done) {
      try { done(null,checked(decoder.decode())) } catch { done(invalidFormat()) }
    },
  })
  await pipeline(createReadStream(path),utf8,parse({ skip_empty_lines:true,max_record_size:262144 }),
    async (rows: AsyncIterable<string[]>) => {
      for await (const row of rows) {
        if (row.length < 2) throw invalidFormat()
        if (row.some(cell => cell.trim())) records++
      }
    })
  if (!records) throw invalidFormat()
}

function readZip(path: string) {
  return new Promise<yauzl.ZipFile>((resolve,reject) => yauzl.open(path,{
    lazyEntries:true,autoClose:false,validateEntrySizes:true,strictFileNames:true,
  },(error,zip) => error ? reject(error) : zip ? resolve(zip) : reject(invalidFormat())))
}

function zipStream(zip: yauzl.ZipFile,entry: yauzl.Entry) {
  return new Promise<Readable>((resolve,reject) => zip.openReadStream(entry,(error,stream) =>
    error ? reject(error) : stream ? resolve(stream) : reject(invalidFormat())))
}

async function xlsx(path: string) {
  const zip = await readZip(path)
  const roots = new Map<string,string>()
  const names = new Set<string>()
  const contentTypes = new Map<string,string>()
  const workbookSheets = new Set<string>()
  const workbookRelations = new Map<string,string>()
  let packageWorkbook = false
  let expanded = 0
  try {
    if (zip.entryCount > 2048) throw invalidFormat()
    await new Promise<void>((resolve,reject) => {
      zip.on('error',reject)
      zip.once('end',resolve)
      zip.on('entry',(entry: yauzl.Entry) => {
        void inspect(entry).then(() => zip.readEntry(),reject)
      })
      zip.readEntry()
      async function inspect(entry: yauzl.Entry) {
        const name = entry.fileName
        if (names.has(name) || name.length > 300 || name.split('/').some(part => part === '..' || part === '.') ||
            (entry.generalPurposeBitFlag & 1) || entry.uncompressedSize > 16 * 1024 * 1024) throw invalidFormat()
        names.add(name)
        expanded += entry.uncompressedSize
        if (expanded > 64 * 1024 * 1024) throw invalidFormat()
        if (name.endsWith('/')) {
          if (entry.uncompressedSize !== 0) throw invalidFormat()
          return
        }
        const stream = await zipStream(zip,entry)
        const xml = /\.(xml|rels)$/i.test(name) ? new SaxesParser({ xmlns:true }) : undefined
        const decoder = xml && new TextDecoder('utf-8',{ fatal:true })
        let size = 0
        xml?.on('doctype',() => { throw invalidFormat() })
        xml?.on('opentag',tag => {
          if (!roots.has(name)) roots.set(name,tag.local)
          const attr = (key: string) => tag.attributes[key]?.value ?? ''
          if (name === '[Content_Types].xml' && tag.local === 'Override') contentTypes.set(attr('PartName'),attr('ContentType'))
          if (name === '_rels/.rels' && tag.local === 'Relationship' && attr('Type').endsWith('/officeDocument') &&
            attr('TargetMode') !== 'External' && attr('Target').replace(/^\//,'') === 'xl/workbook.xml') packageWorkbook = true
          if (name === 'xl/workbook.xml' && tag.local === 'sheet') {
            const relation = Object.values(tag.attributes).find(attribute => attribute.local === 'id' && attribute.uri.endsWith('/relationships'))
            if (relation) workbookSheets.add(relation.value)
          }
          if (name === 'xl/_rels/workbook.xml.rels' && tag.local === 'Relationship' &&
            attr('Type').endsWith('/worksheet') && attr('TargetMode') !== 'External') {
            const target = attr('Target')
            workbookRelations.set(attr('Id'),posix.normalize(target.startsWith('/') ? target.slice(1) : 'xl/' + target))
          }
        })
        for await (const chunk of stream) {
          size += chunk.length
          if (size > entry.uncompressedSize) throw invalidFormat()
          if (xml && decoder) xml.write(decoder.decode(chunk,{ stream:true }))
        }
        if (xml && decoder) xml.write(decoder.decode()).close()
      }
    })
    if (!packageWorkbook || roots.get('[Content_Types].xml') !== 'Types' || roots.get('_rels/.rels') !== 'Relationships' ||
        roots.get('xl/workbook.xml') !== 'workbook' || roots.get('xl/_rels/workbook.xml.rels') !== 'Relationships' ||
        contentTypes.get('/xl/workbook.xml') !== 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml' ||
        !workbookSheets.size) throw invalidFormat()
    for (const sheet of workbookSheets) {
      const target = workbookRelations.get(sheet)
      if (!target || roots.get(target) !== 'worksheet' ||
        contentTypes.get('/' + target) !== 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml') throw invalidFormat()
    }
  } finally { zip.close() }
}

export async function validateFile(path: string,type: keyof typeof mime) {
  try { await ({ pdf,xlsx,csv })[type](path) }
  catch (error) { if (error instanceof RequestError) throw error; throw invalidFormat() }
}
