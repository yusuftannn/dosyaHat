import { useEffect, useRef, useState } from 'react'
import { MAX_FILE_BYTES } from '../shared/file-policy.js'
import { ErrorText } from './ui'

type UploadResult = { id:string; version:number; deduplicated:boolean }
export function FileUpload({ token,item,onSaved,onAccessChanged }: {
  token:string; item:string; onSaved:() => void; onAccessChanged:() => void
}) {
  const [file,setFile] = useState<File>()
  const [progress,setProgress] = useState<number>()
  const [error,setError] = useState('')
  const [notice,setNotice] = useState('')
  const [retry,setRetry] = useState(false)
  const attempt = useRef('')
  const chosen = useRef<HTMLInputElement>(null)
  const request = useRef<XMLHttpRequest | null>(null)
  useEffect(() => () => {
    const active = request.current
    if (active) {
      active.onload = active.onerror = active.ontimeout = active.onabort = null
      active.upload.onprogress = active.upload.onload = null
      active.abort()
    }
  },[])
  const busy = progress !== undefined

  function send() {
    if (!file || request.current) return
    const xhr = new XMLHttpRequest()
    request.current = xhr
    setError(''); setNotice(''); setRetry(false); setProgress(0)
    xhr.open('POST','/api/producer/items/' + encodeURIComponent(item) + '/upload')
    xhr.timeout = 330_000
    xhr.responseType = 'json'
    xhr.setRequestHeader('Content-Type','application/octet-stream')
    xhr.setRequestHeader('X-Invite-Token',token)
    xhr.setRequestHeader('X-Upload-Attempt',attempt.current)
    xhr.setRequestHeader('X-File-Name',encodeURIComponent(file.name))
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) setProgress(Math.min(100,Math.floor(event.loaded / event.total * 100)))
    }
    xhr.upload.onload = () => setProgress(100)
    function finish() {
      request.current = null
      setProgress(undefined)
    }
    xhr.onerror = xhr.ontimeout = xhr.onabort = () => {
      finish()
      setError('Bağlantı kesildi veya yanıt alınamadı. Aynı dosyayla yeniden deneyebilirsiniz.')
      setRetry(true)
    }
    xhr.onload = () => {
      finish()
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response?.id) {
        const result = xhr.response as UploadResult
        setNotice(result.deduplicated ? 'Aynı içerik zaten güncel sürümde kayıtlı. Yeni sürüm açılmadı.' : 'Sürüm ' + result.version + ' kaydedildi ve incelemeye alındı.')
        setFile(undefined)
        if (chosen.current) chosen.current.value = ''
        onSaved()
      } else {
        setError(xhr.response?.error?.message ?? 'Yükleme tamamlanamadı.')
        setRetry(xhr.status >= 500)
        if (xhr.status === 401 || xhr.status === 404) onAccessChanged()
      }
    }
    xhr.send(file)
  }

  return <div className="file-upload" aria-busy={busy}>
    <label>Dosya seçin<input ref={chosen} type="file" accept=".pdf,.xlsx,.csv" disabled={busy}
      onChange={event => {
        const selected = event.target.files?.[0]
        setError(''); setNotice(''); setRetry(false); setFile(undefined)
        if (!selected) return
        if (!/\.(pdf|xlsx|csv)$/i.test(selected.name)) setError('PDF, XLSX veya CSV dosyası seçin.')
        else if (selected.size > MAX_FILE_BYTES || !selected.size) setError('Dosya boş olmamalı ve 25 MB’ı aşmamalı.')
        else {
          setFile(selected)
          attempt.current = crypto.randomUUID()
        }
      }} /></label>
    <small>PDF, XLSX veya CSV · En fazla 25 MB</small>
    {file && <span className="file-name">{file.name}</span>}
    {busy && <div role="status">{progress === 100 ? 'Dosya doğrulanıyor ve taranıyor…' : 'Aktarılıyor · %' + progress}
      <progress max={100} value={progress} aria-label="Dosya aktarımı" /></div>}
    <ErrorText value={error} />
    {notice && <p className="success-message" role="status">{notice}</p>}
    <button type="button" className="primary" disabled={busy || !file} onClick={send}>{retry ? 'Tekrar dene' : 'Dosyayı yükle'}</button>
  </div>
}
