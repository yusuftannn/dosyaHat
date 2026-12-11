import { useState } from 'react'
import { Badge, ErrorText } from './ui'
import { itemLabel } from './request-status'

export type FileVersion = { id:string; number:number; name:string; size:number; createdAt:string; status:string; reason?:string }
const bytes = new Intl.NumberFormat('tr-TR')
const when = new Intl.DateTimeFormat('tr-TR',{ dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Istanbul' })

export function VersionHistory({ request,versions }: { request:string; versions?:FileVersion[] | null }) {
  if (!versions?.length) return <p className="muted">Henüz dosya yüklenmedi.</p>
  const [current,...history] = versions
  return <div className="versions"><VersionRow request={request} version={current} current />
    {history.length > 0 && <details><summary>Önceki sürümler ({history.length})</summary>
      {history.map(version => <VersionRow key={version.id} request={request} version={version} />)}</details>}
  </div>
}

function VersionRow({ request,version,current = false }: { request:string; version:FileVersion; current?:boolean }) {
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  async function download() {
    setError(''); setBusy(true)
    try {
      const response = await fetch('/api/requests/' + encodeURIComponent(request) + '/versions/' + encodeURIComponent(version.id) + '/download')
      if (!response.ok) {
        const message = (await response.json()).error?.message
        setError(message ?? 'Dosya indirilemedi.')
        return
      }
      const url = URL.createObjectURL(await response.blob())
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = version.name
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url),1000)
    } catch { setError('Dosya indirilemedi. Daha sonra yeniden deneyin.') }
    finally { setBusy(false) }
  }
  return <div className="version-entry">
    <div className="section-heading"><strong>{current ? 'Güncel sürüm' : 'Sürüm geçmişi'} · v{version.number}</strong><Badge>{itemLabel(version.status)}</Badge></div>
    <p className="file-name">{version.name}</p><small>{bytes.format(version.size)} bayt · {when.format(new Date(version.createdAt))}</small>
    {version.reason && <p className="notice">{version.reason}</p>}
    <button type="button" onClick={() => void download()} disabled={busy} aria-label={'Sürüm ' + version.number + ' indir'}>
      {busy ? 'İndiriliyor…' : 'Dosyayı indir'}
    </button>
    <ErrorText value={error} />
  </div>
}
