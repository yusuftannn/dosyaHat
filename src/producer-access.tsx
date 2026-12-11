import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocation } from 'react-router-dom'
import { api, ApiError, errorMessage, json } from './api'
import { itemLabel, requestLabels } from './request-status'
import { Badge, date, ErrorText, Heading, StatusPanel } from './ui'
import { FileUpload } from './file-upload'

type View = { verified:false } | { verified:true; request:{
  status:'open'|'completed'; dueDate:string; facility:string; period:string;
  items: { id:string; name:string; scope:'facility'|'product'; product:string|null; status:string|null; reason:string|null }[];
} }

export function ProducerAccess() {
  const token = useLocation().hash.slice(1)
  return <Access key={token} token={token} />
}

function Access({ token }: { token:string }) {
  const [view,setView] = useState<View>()
  const [busy,setBusy] = useState<'request'|'verify'>()
  const [error,setError] = useState('')
  const [closed,setClosed] = useState(!/^[A-Za-z0-9_-]{43}$/.test(token))
  const [initializing,setInitializing] = useState(!closed)
  const [requested,setRequested] = useState(false)
  const [showCode,setShowCode] = useState(false)
  const [revision,setRevision] = useState(0)
  const [code,setCode] = useState('')
  const [codeError,setCodeError] = useState('')
  const codeInput = useRef<HTMLInputElement>(null)
  const actionPending = useRef(false)
  function handle(error: unknown) {
    if (error instanceof ApiError && error.status === 404) { setClosed(true); setView(undefined) }
    else setError(errorMessage(error))
  }
  useEffect(() => {
    if (closed) return
    const controller = new AbortController()
    api<View>('/producer/view',{ ...json('POST',{ token }),signal:controller.signal }).then(data => {
      if (controller.signal.aborted) return
      if (data.verified && data.request.items.some(item => typeof item.id !== 'string' || !item.id)) {
        setView(undefined)
        setError('Belge kalemleri yüklenemedi. Tekrar deneyin.')
        return
      }
      setView(data)
    }).catch(error => {
      if (!controller.signal.aborted) handle(error)
    }).finally(() => {
      if (!controller.signal.aborted) setInitializing(false)
    })
    return () => controller.abort()
  },[token,closed,revision])

  async function requestCode() {
    if (actionPending.current) return
    actionPending.current = true
    setBusy('request'); setError(''); setCodeError('')
    try {
      await api('/producer/code',json('POST',{ token }))
      setCode('')
      setRequested(true)
      setShowCode(true)
      if (showCode) codeInput.current?.focus()
    } catch (error) { handle(error) }
    finally { actionPending.current = false; setBusy(undefined) }
  }
  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (actionPending.current) return
    if (!/^[0-9]{6}$/.test(code)) {
      setCodeError('E-postadaki 6 haneli kodu girin.')
      codeInput.current?.focus()
      return
    }
    actionPending.current = true
    setBusy('verify'); setError(''); setCodeError('')
    try {
      await api('/producer/verify',json('POST',{ token,code }))
      setCode('')
      setInitializing(true)
      setRevision(value => value + 1)
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setCodeError(error.message)
        codeInput.current?.focus()
      } else handle(error)
    } finally { actionPending.current = false; setBusy(undefined) }
  }
  useEffect(() => { if (showCode) codeInput.current?.focus() },[showCode])
  const request = view?.verified ? view.request : undefined
  return <main className={'external producer-page' + (!request ? ' auth-page' : '')}>
    <span className="external-brand"><span className="brand-mark" aria-hidden="true">D</span> DosyaHat</span>
    <Heading title={request ? 'Belge talebi' : closed ? 'Davet bağlantısı' : 'E-posta doğrulaması'} />
    {closed ? <section className="surface external-card closed-card" role="alert">
      <h2>Erişim kapalı</h2><p>Bağlantı geçersiz, iptal edilmiş veya süresi dolmuş olabilir. Danışmanınızdan yeni davet isteyin.</p>
    </section>
      : initializing ? <section className="surface"><StatusPanel loading>Talep yükleniyor…</StatusPanel></section>
        : request ? <>
          <section className="surface external-card detail-summary panel-space" aria-label="Talep bilgileri">
            <div className="section-heading"><div><small>Tesis</small><h2>{request.facility}</h2></div>
              <Badge>{requestLabels[request.status]}</Badge></div>
            <dl className="info-grid"><div><dt>Dönem</dt><dd>{request.period}</dd></div>
              <div><dt>Son tarih</dt><dd><time dateTime={request.dueDate}>{date(request.dueDate)}</time></dd></div></dl>
          </section>
          <section className="surface external-card producer-items"><h2>Belge kalemleri</h2>
          {request.items.length === 0 && <StatusPanel>Bu talepte belge kalemi yok.</StatusPanel>}
          <ul className="internal-items">{request.items.map(item => <li key={item.id}>
            <div className="section-heading"><h3>{item.name}</h3><Badge>{itemLabel(item.status)}</Badge></div>
            <p className="muted">{item.scope === 'facility' ? 'Tesis kapsamı' : item.product}</p>
            {item.reason && <p className="notice"><strong>Revizyon gerekçesi</strong><br />{item.reason}</p>}
            <FileUpload token={token} item={item.id}
              onSaved={() => setRevision(value => value + 1)} onAccessChanged={() => setRevision(value => value + 1)} />
          </li>)}</ul></section>
        </> : <section className="surface external-card verification-card" aria-busy={!!busy}>
          {!view ? <button onClick={() => { setError(''); setInitializing(true); setRevision(value => value + 1) }}>Tekrar dene</button>
            : showCode ? <>
              {requested && <p className="success-message" role="status">Kod e-postası sıraya alındı.</p>}
              <form noValidate onSubmit={event => void verify(event)}>
                <label>Doğrulama kodu<input ref={codeInput} className="code-input" name="code" inputMode="numeric" autoComplete="one-time-code"
                  aria-invalid={!!codeError} aria-describedby={codeError ? 'code-help code-error' : 'code-help'} value={code}
                  onChange={event => { setCode(event.target.value.replace(/\D/g,'').slice(0,6)); setCodeError('') }} /></label>
                <small id="code-help">E-postadaki 6 haneli kodu girin veya yapıştırın.</small>
                {codeError && <p className="field-error" id="code-error" role="alert">{codeError}</p>}
                <button className="primary" disabled={!!busy}>{busy === 'verify' ? 'Doğrulanıyor…' : 'Doğrula'}</button>
              </form>
              <button className="text-button" disabled={!!busy} onClick={() => void requestCode()}>{busy === 'request' ? 'Kod isteniyor…' : 'Yeni kod iste'}</button>
            </> : <>
              <p className="muted">Belge talebini açmak için davette kayıtlı e-posta adresine doğrulama kodu isteyin.</p>
              <button className="primary" disabled={!!busy} onClick={() => void requestCode()}>
                {busy === 'request' ? 'Kod isteniyor…' : 'Doğrulama kodu iste'}
              </button>
              <button className="text-button" disabled={!!busy} onClick={() => setShowCode(true)}>Kodum var</button>
            </>}
          <ErrorText value={error} />
        </section>}
  </main>
}
