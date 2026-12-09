import { useEffect, useState, type FormEvent } from 'react'
import { useLocation } from 'react-router-dom'
import { api, ApiError, errorMessage, json } from './api'
import { itemLabel, requestLabels } from './requests'
import { Badge, date, ErrorText, Heading } from './ui'

type View = { verified:false } | { verified:true; request:{
  status:'open'|'completed'; dueDate:string; facility:string; period:string;
  items: { name:string; scope:'facility'|'product'; product:string|null; status:string|null; reason:string|null }[];
} }

export function ProducerAccess() {
  const token = useLocation().hash.slice(1)
  return <Access key={token} token={token} />
}

function Access({ token }: { token:string }) {
  const [view,setView] = useState<View>()
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [closed,setClosed] = useState(!/^[A-Za-z0-9_-]{43}$/.test(token))
  const [initializing,setInitializing] = useState(!closed)
  const [requested,setRequested] = useState(false)
  const [revision,setRevision] = useState(0)
  function handle(error: unknown) {
    if (error instanceof ApiError && error.status === 404) { setClosed(true); setView(undefined) }
    else setError(errorMessage(error))
  }
  useEffect(() => {
    if (closed) return
    const controller = new AbortController()
    api<View>('/producer/view',{ ...json('POST',{ token }),signal:controller.signal }).then(data => {
      if (!controller.signal.aborted) setView(data)
    }).catch(error => {
      if (!controller.signal.aborted) handle(error)
    }).finally(() => {
      if (!controller.signal.aborted) setInitializing(false)
    })
    return () => controller.abort()
  },[token,closed,revision])

  async function requestCode() {
    setBusy(true); setError('')
    try {
      await api('/producer/code',json('POST',{ token }))
      setRequested(true)
    } catch (error) { handle(error) }
    finally { setBusy(false) }
  }
  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true); setError('')
    const form = event.currentTarget
    try {
      await api('/producer/verify',json('POST',{ token,code:new FormData(form).get('code') }))
      form.reset()
      setInitializing(true)
      setRevision(value => value + 1)
    } catch (error) { handle(error) }
    finally { setBusy(false) }
  }
  const request = view?.verified ? view.request : undefined
  return <main className="external">
    <span className="external-brand">DosyaHat</span>
    <Heading title="Belge talebi" />
    {closed ? <p className="surface external-card" role="alert">Bağlantı geçersiz veya erişim kapalı. Danışmanınızdan yeni davet isteyin.</p>
      : initializing ? <p role="status">Talep yükleniyor…</p>
        : request ? <>
          <section className="surface request-meta" aria-label="Talep bilgileri">
            <div><small>Tesis</small><strong>{request.facility}</strong></div>
            <div><small>Dönem</small><strong>{request.period}</strong></div>
            <div><small>Son tarih</small><strong>{date(request.dueDate)}</strong></div>
            <Badge>{requestLabels[request.status]}</Badge>
          </section>
          <div className="upload-list">{request.items.map((item,index) => <section className="surface upload-card" key={index}>
            <div className="version-title"><h2>{item.name}</h2><Badge>{itemLabel(item.status)}</Badge></div>
            <p className="muted">{item.scope === 'facility' ? 'Tesis kapsamı' : item.product}</p>
            {item.reason && <p className="notice"><strong>Revizyon gerekçesi</strong><br />{item.reason}</p>}
          </section>)}</div>
        </> : <section className="surface external-card">
          <h2>E-posta doğrulaması</h2>
          {view ? <>
            <p className="panel-space">Kod, davette kayıtlı adrese gönderilir.</p>
            <button className={requested ? '' : 'primary'} disabled={busy} onClick={() => void requestCode()}>
              {requested ? 'Yeni kod iste' : 'Doğrulama kodu iste'}
            </button>
            {requested && <p role="status">Kod e-postası sıraya alındı.</p>}
            <form onSubmit={event => void verify(event)}>
              <label>Doğrulama kodu<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>
              <button className="primary" disabled={busy}>Doğrula</button>
            </form>
          </> : <button onClick={() => { setError(''); setInitializing(true); setRevision(value => value + 1) }}>Tekrar dene</button>}
          <ErrorText value={error} />
        </section>}
  </main>
}
