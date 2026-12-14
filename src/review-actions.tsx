import { useState } from 'react'
import { MAX_REVIEW_REASON } from '../shared/review-policy.js'
import { api, ApiError, errorMessage, json } from './api'
import { Dialog,ErrorText } from './ui'

export function ReviewActions({ request,item,version,enabled,onChange,onExpired }:{
  request:string; item:string; version?:string; enabled:boolean; onChange:()=>void; onExpired:()=>void
}) {
  const [revision,setRevision] = useState<string>()
  const [reason,setReason] = useState('')
  const [error,setError] = useState('')
  const [notice,setNotice] = useState('')
  const [busy,setBusy] = useState(false)
  async function decide(decision:'accepted'|'revision_requested',target?:string) {
    if (!target || busy) return
    setError('');setNotice('')
    if (decision==='revision_requested' && !reason.trim()) {setError('Revizyon gerekçesini yazın.');return}
    setBusy(true)
    try {
      await api('/requests/'+request+'/items/'+item+'/review',json('POST',{versionId:target,decision,reason}))
      setNotice(decision==='accepted'?'Sürüm kabul edildi.':'Revizyon istendi.')
      setRevision(undefined)
      onChange()
    } catch(error) {
      if (error instanceof ApiError && error.status===401) onExpired()
      else {
        setError(errorMessage(error))
        if (error instanceof ApiError && error.status===409) {setRevision(undefined);onChange()}
      }
    } finally {setBusy(false)}
  }
  return <>
    {enabled && <div className="actions review-actions">
      <button className="primary" disabled={busy} onClick={()=>void decide('accepted',version)}>Sürümü kabul et</button>
      <button disabled={busy} onClick={()=>{setError('');setReason('');setRevision(version)}}>Revizyon iste</button>
    </div>}
    {!revision && <ErrorText value={error}/>}
    {notice && <p className="success-message" role="status">{notice}</p>}
    {revision && <Dialog title="Revizyon iste" close={()=>{if (!busy) {setError('');setRevision(undefined)}}}>
      <form onSubmit={event=>{event.preventDefault();void decide('revision_requested',revision)}}>
        <label>Revizyon gerekçesi<textarea rows={4} maxLength={MAX_REVIEW_REASON} value={reason} onChange={event=>setReason(event.target.value)}/></label>
        <ErrorText value={error}/><button className="primary" disabled={busy}>Revizyonu kaydet</button>
      </form>
    </Dialog>}
  </>
}
