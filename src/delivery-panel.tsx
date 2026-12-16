import { useState,type FormEvent } from 'react'
import { api,ApiError,errorMessage,json } from './api'
import { Badge,date,ErrorText,StatusPanel } from './ui'
import { useResult } from './use-result'
import type { FileVersion } from './version-history'

type Selection = { itemId:string;versionId:string;displayName:string }
type Draft = { title:string;language:'tr'|'en';email:string;items:Selection[] }
type Packet = Omit<Draft,'items'> & { id:string;publishedAt:string|null;shareActive:boolean;
  mailStatus:'queued'|'sent'|'failed'|'cancelled'|null;
  items:(Selection & {fileName:string;versionNumber:number})[] }
type Item = { id:string;name:string;versions?:FileVersion[]|null }
const mailLabels = {queued:'Sırada',sent:'SMTP’ye iletildi',failed:'Gönderilemedi',cancelled:'Gönderim iptal edildi'}
const blank:Draft = {title:'',language:'tr',email:'',items:[]}

export function DeliveryPanel({request,status,archived,items,onExpired,refresh}:{
  request:string;status:string;archived:boolean;items:Item[];onExpired:()=>void;refresh:()=>void
}) {
  const base = '/requests/'+request+'/packages'
  const [revision,setRevision] = useState(0)
  const result = useResult<Packet[]>(base,onExpired,revision,true)
  const [draft,setDraft] = useState<Draft>()
  const [editing,setEditing] = useState<string>()
  const [busy,setBusy] = useState(false)
  const [note,setNote] = useState<{error?:string;success?:string;target?:string}>({})
  function edit(packet?:Packet) {
    setDraft(packet ? {title:packet.title,language:packet.language,email:packet.email??'',
      items:packet.items.map(({itemId,versionId,displayName})=>({itemId,versionId,displayName}))} : blank)
    setEditing(packet?.id);setNote({})
  }
  async function run(path:string,options:RequestInit,success:string,target?:string) {
    if (busy) return
    setBusy(true);setNote({})
    try {
      await api(base+path,options)
      setNote({success,target})
      setRevision(value=>value+1);refresh()
      if (draft) setDraft(undefined)
    } catch(error) {
      if (error instanceof ApiError && error.status===401) onExpired()
      else setNote({error:errorMessage(error),target})
      setRevision(value=>value+1);refresh()
    } finally {setBusy(false)}
  }
  function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (draft) void run(editing?'/'+editing:'',json(editing?'PUT':'POST',draft),'Paket taslağı kaydedildi.')
  }
  return <section id="request-delivery" tabIndex={-1} className="surface external-card panel-space delivery-card">
    <div className="section-heading"><h2>Teslim paketleri</h2>
      {!archived && status==='completed' && !draft && <button className="primary" onClick={()=>edit()}>Yeni paket taslağı</button>}
    </div>
    {status!=='completed' && !archived && <p className="muted">Paket hazırlamak için talebin tüm kalemlerini kabul edin.</p>}
    {draft && <form className="delivery-form" onSubmit={save} aria-busy={busy}>
      <fieldset disabled={busy}><legend>{editing?'Paket taslağını düzenle':'Yeni paket taslağı'}</legend>
        <div className="field-row">
          <label>Paket başlığı<input required maxLength={200} value={draft.title} onChange={event=>setDraft({...draft,title:event.target.value})}/></label>
          <label>Paket dili<select value={draft.language} onChange={event=>setDraft({...draft,language:event.target.value==='en'?'en':'tr'})}>
            <option value="tr">Türkçe</option><option value="en">İngilizce</option>
          </select></label>
          <label>Alıcı e-postası<input required type="email" value={draft.email} onChange={event=>setDraft({...draft,email:event.target.value})}/></label>
        </div>
        <ul className="internal-items">{items.map(item=>{
          const current = item.versions?.[0]
          const selection = draft.items.find(entry=>entry.itemId===item.id)
          const eligible = current?.status==='accepted'
          const stale = selection && selection.versionId!==current?.id
          return <li key={item.id}>
            <label className="check"><input type="checkbox" checked={!!selection} disabled={!selection&&!eligible}
              onChange={event=>setDraft({...draft,items:event.target.checked&&current
                ? [...draft.items,{itemId:item.id,versionId:current.id,displayName:''}]
                : draft.items.filter(entry=>entry.itemId!==item.id)})}/>{item.name}</label>
            {stale && <p className="notice">Taslakta önceki sürüm seçili. {eligible && <button type="button"
              onClick={()=>setDraft({...draft,items:draft.items.map(entry=>entry.itemId===item.id?{...entry,versionId:current.id}:entry)})}>v{current.number} seç</button>}</p>}
            {selection && draft.language==='en' && <label>İngilizce görünen ad · {item.name}
              <input required maxLength={200} value={selection.displayName} onChange={event=>setDraft({...draft,items:draft.items.map(entry=>
                entry.itemId===item.id?{...entry,displayName:event.target.value}:entry)})}/></label>}
          </li>
        })}</ul>
      </fieldset>
      <div className="actions"><button className="primary" disabled={busy||status!=='completed'||!draft.items.length}>Paketi kaydet</button>
        <button type="button" disabled={busy} onClick={()=>{setDraft(undefined);setNote({})}}>Vazgeç</button></div>
    </form>}
    {!note.target && <><ErrorText value={note.error??''}/>{note.success && <p className="success-message" role="status">{note.success}</p>}</>}
    {result?.error ? <ErrorText value={result.error}/> : !result?.value ? <StatusPanel loading>Paketler yükleniyor…</StatusPanel>
      : !result.value.length ? <StatusPanel>Henüz teslim paketi yok.</StatusPanel>
        : <ul className="internal-items">{result.value.map(packet=><li key={packet.id}>
          <div className="section-heading"><strong>{packet.title}</strong><div className="badges">
            <Badge>{packet.publishedAt?'Yayımlandı':'Taslak'}</Badge>
            {packet.publishedAt&&!packet.shareActive&&<Badge>Paylaşım kapalı</Badge>}
            {packet.mailStatus&&<Badge>{mailLabels[packet.mailStatus]}</Badge>}</div></div>
          <p className="muted">{packet.language==='en'?'İngilizce':'Türkçe'} · {packet.email}{packet.publishedAt&&' · '+date(packet.publishedAt)}</p>
          <ol>{packet.items.map(entry=><li key={entry.itemId}>{entry.displayName}<small>v{entry.versionNumber} · {entry.fileName}</small></li>)}</ol>
          {!archived && <div className="actions">
            {!packet.publishedAt&&<><button disabled={busy||!!draft} onClick={()=>edit(packet)}>Taslağı düzenle</button>
              <button className="primary" disabled={busy||!!draft} onClick={()=>void run('/'+packet.id+'/publish',{method:'POST'},'Paket yayımlandı.',packet.id)}>Paketi yayımla</button></>}
            {packet.shareActive&&<button className="danger-button" disabled={busy} onClick={()=>void run('/'+packet.id+'/revoke',{method:'POST'},'Paket paylaşımı kapatıldı.',packet.id)}>Paylaşımı iptal et</button>}
          </div>}
          {note.target===packet.id&&<><ErrorText value={note.error??''}/>{note.success&&<p className="success-message" role="status">{note.success}</p>}</>}
        </li>)}</ul>}
  </section>
}
