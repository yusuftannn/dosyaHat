import { useEffect,useState,type FormEvent } from 'react'
import { useLocation } from 'react-router-dom'
import { api,ApiError,json } from './api'
import { ErrorText,Heading,StatusPanel } from './ui'

type FileRow = { id:string; displayName:string;fileName:string;size:number }
type PackageView = { title:string;language:'tr'|'en';publishedAt:string;
  snapshot:{customer:string;facility:string;period:string};items:FileRow[] }
type View = { verified:false;language:'tr'|'en' } | ({verified:true}&PackageView)
const labels = {
  tr:{title:'Teslim paketi',loading:'Paket yükleniyor…',closed:'Paket erişimi kapalı.',request:'Doğrulama kodu iste',verify:'Doğrula',
    code:'Doğrulama kodu',queued:'Kod e-postası sıraya alındı.',existing:'Kodum var',files:'Belgeler',customer:'Müşteri',facility:'Tesis',
    period:'Dönem',published:'Yayımlandı',download:'İndir',invalid:'Kod geçersiz veya süresi dolmuş.',failure:'İşlem tamamlanamadı. Tekrar deneyin.',
    limited:'Kod isteme sınırına ulaşıldı. Daha sonra tekrar deneyin.',retry:'Tekrar dene',missing:'Dosya depoda bulunamadı.',busy:'İşleniyor…'},
  en:{title:'Delivery package',loading:'Loading package…',closed:'Package access is closed.',request:'Request verification code',verify:'Verify',
    code:'Verification code',queued:'Verification email queued.',existing:'I have a code',files:'Documents',customer:'Customer',facility:'Facility',
    period:'Period',published:'Published',download:'Download',invalid:'The code is invalid or expired.',failure:'The operation failed. Try again.',
    limited:'Too many code requests. Try again later.',retry:'Try again',missing:'The file is unavailable.',busy:'Working…'},
}
export function RecipientAccess() {
  const token=useLocation().hash.slice(1)
  return <Recipient key={token} token={token}/>
}

function Recipient({token}:{token:string}) {
  const [view,setView]=useState<View>()
  const [language,setLanguage]=useState<'tr'|'en'>('tr')
  const [closed,setClosed]=useState(!/^[A-Za-z0-9_-]{43}$/.test(token))
  const [loadError,setLoadError]=useState(false)
  const [revision,setRevision]=useState(0)
  const [busy,setBusy]=useState(false)
  const [requested,setRequested]=useState(false)
  const [showCode,setShowCode]=useState(false)
  const [code,setCode]=useState('')
  const [error,setError]=useState<'invalid'|'failure'|'limited'|'missing'>()
  const t=labels[language]
  useEffect(()=>{
    if(closed) return
    const controller=new AbortController()
    let timer:ReturnType<typeof setTimeout>
    async function load() {
      try {
        const data=await api<View>('/recipient/view',{...json('POST',{token}),signal:controller.signal})
        if (!controller.signal.aborted) {setView(data);setLanguage(data.language);setLoadError(false)}
      } catch(error) {
        if (controller.signal.aborted) return
        setView(undefined)
        if (error instanceof ApiError && error.status===404) setClosed(true)
        else setLoadError(true)
      }
      if (!controller.signal.aborted) timer=setTimeout(()=>void load(),2500)
    }
    void load()
    return()=>{controller.abort();clearTimeout(timer)}
  },[closed,token,revision])

  async function send(action:'code'|'verify',event?:FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    setBusy(true);setError(undefined)
    try {
      await api('/recipient/'+action,json('POST',action==='code'?{token}:{token,code}))
      if (action==='code') {setRequested(true);setShowCode(true);setCode('')}
      else {setCode('');setRevision(value=>value+1)}
    } catch(error) {
      if(error instanceof ApiError && error.status===404) {setView(undefined);setClosed(true)}
      else if(error instanceof ApiError && error.status===401) setError('invalid')
      else if(error instanceof ApiError && error.status===429) setError('limited')
      else setError('failure')
    } finally {setBusy(false)}
  }
  async function download(file:FileRow) {
    setBusy(true);setError(undefined)
    try {
      const response=await fetch('/api/recipient/items/'+encodeURIComponent(file.id)+'/download',json('POST',{token}))
      if(!response.ok) {
        const body=await response.json()
        if(body.error?.code==='file_unavailable') setError('missing')
        else if(response.status===401||response.status===404) {setView(undefined);setRevision(value=>value+1)}
        else setError('failure')
        return
      }
      const url=URL.createObjectURL(await response.blob())
      const link=document.createElement('a')
      link.href=url;link.download=file.fileName;link.click()
      setTimeout(()=>URL.revokeObjectURL(url),1000)
    } catch {setError('failure')}
    finally {setBusy(false)}
  }
  return <main className={'external producer-page'+(!view?.verified?' auth-page':'')} lang={language}>
    <span className="external-brand"><span className="brand-mark" aria-hidden="true">D</span> DosyaHat</span>
    <Heading title={view?.verified?view.title:t.title}/>
    {closed ? <section className="surface external-card closed-card" role="alert">{t.closed}</section>
      : loadError ? <section className="surface external-card"><ErrorText value={t.failure}/><button onClick={()=>setRevision(value=>value+1)}>{t.retry}</button></section>
        : !view ? <StatusPanel loading>{t.loading}</StatusPanel>
          : view.verified ? <>
            <section className="surface external-card panel-space"><dl className="info-grid">
              <div><dt>{t.customer}</dt><dd>{view.snapshot?.customer}</dd></div><div><dt>{t.facility}</dt><dd>{view.snapshot?.facility}</dd></div>
              <div><dt>{t.period}</dt><dd>{view.snapshot?.period}</dd></div>
              <div><dt>{t.published}</dt><dd>{new Intl.DateTimeFormat(language==='en'?'en-GB':'tr-TR',{dateStyle:'medium',timeZone:'Europe/Istanbul'}).format(new Date(view.publishedAt))}</dd></div>
            </dl></section>
            <section className="surface external-card"><h2>{t.files}</h2>
              <ul className="internal-items">{view.items.map(file=><li key={file.id}>
                <div className="section-heading"><strong>{file.displayName}</strong>
                  <button disabled={busy} onClick={()=>void download(file)}>{t.download}</button></div>
                <small className="file-name">{file.fileName}</small>
              </li>)}</ul>
              <ErrorText value={error?t[error]:''}/>
            </section>
          </> : <section className="surface external-card verification-card">
            {requested&&<p className="success-message" role="status">{t.queued}</p>}
            {showCode&&<form onSubmit={event=>void send('verify',event)}>
              <label>{t.code}<input className="code-input" required pattern="[0-9]{6}" inputMode="numeric" autoComplete="one-time-code"
                value={code} onChange={event=>setCode(event.target.value.replace(/\D/g,'').slice(0,6))}/></label>
              <button className="primary" disabled={busy}>{busy?t.busy:t.verify}</button>
            </form>}
            <button className={showCode?'text-button':'primary'} disabled={busy} onClick={()=>void send('code')}>{t.request}</button>
            {!showCode&&<button className="text-button" onClick={()=>setShowCode(true)}>{t.existing}</button>}
            <ErrorText value={error?t[error]:''}/>
          </section>}
  </main>
}
