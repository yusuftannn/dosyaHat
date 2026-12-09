import { useEffect, useState, type FormEvent } from 'react'
import { Link, useMatch, useNavigate, useSearchParams } from 'react-router-dom'
import { api, ApiError, errorMessage, json } from './api'
import { Badge, date, ErrorText } from './ui'

type Entry = { id:string; name:string }
type Options = { customers:(Entry & { archivedAt:string | null })[];
  facilities:(Entry & { customerId:string; products:Entry[] })[]; periods:Entry[] }
type Row = { id:string; customer:string; facility:string; facilityId:string; period:string; dueDate:string;
  status:'draft'|'open'|'completed'; archived:boolean; overdue:boolean; accepted:number; itemCount:number }
type Item = { id:string; name:string; scope:'facility'|'product'; productId:string | null; status:string | null; reason:string | null }
type Invitation = { id:string; email:string; active:boolean; revokedAt:string | null; expiresAt:string;
  mailStatus:'queued'|'sent'|'failed'|'cancelled'|null }
type Detail = Row & { items:Item[]; invitations:Invitation[] }
type EditableItem = { key:string; name:string; productId:string | null }
export const requestLabels = { draft:'Taslak',open:'Açık',completed:'Tamamlandı' }
const itemLabels: Record<string, string> = { accepted:'Kabul edildi',in_review:'İncelemede',revision_requested:'Revizyon istendi' }
export const itemLabel = (status: string | null) => itemLabels[status ?? ''] ?? 'Bekliyor'
const mailLabels = { queued:'Sırada',sent:'SMTP’ye iletildi',failed:'Gönderilemedi',cancelled:'Gönderim iptal edildi' }
const emptyItem = (): EditableItem => ({ key:crypto.randomUUID(),name:'',productId:null })

function useResult<T>(path: string, onExpired: () => void, revision = 0, poll = false) {
  const [result,setResult] = useState<{ path:string; value?:T; error?:string }>()
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const value = await api<T>(path,{ signal:controller.signal })
        if (!controller.signal.aborted) setResult({ path,value })
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof ApiError && error.status === 401) onExpired()
        else setResult({ path,error:errorMessage(error) })
      }
      if (!controller.signal.aborted && poll) timer = setTimeout(() => void load(),2500)
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  },[path,onExpired,revision,poll])
  return result?.path === path ? result : undefined
}

export function InternalRequests({ onExpired }: { onExpired: () => void }) {
  const create = useMatch('/panel/talepler/yeni')
  const detail = useMatch('/panel/talepler/:id')
  const [retry,setRetry] = useState(0)
  const options = useResult<Options>('/request-options',onExpired,retry)
  if (options?.error) return <><ErrorText value={options.error} /><button onClick={() => setRetry(value => value + 1)}>Tekrar dene</button></>
  if (!options?.value) return <p role="status">Talep seçenekleri yükleniyor…</p>
  return create ? <NewDraft options={options.value} onExpired={onExpired} />
    : detail?.params.id ? <RequestDetail key={detail.params.id} id={detail.params.id} options={options.value} onExpired={onExpired} />
      : <RequestList options={options.value} onExpired={onExpired} />
}

function RequestList({ options,onExpired }: { options:Options; onExpired:() => void }) {
  const [filter,setFilter] = useSearchParams()
  const [mobile,setMobile] = useState(false)
  const [retry,setRetry] = useState(0)
  const result = useResult<{ requests:Row[]; total:number }>('/requests?' + filter,onExpired,retry)
  const page = Number(filter.get('page') ?? 1)
  function change(key: string,value: string) {
    const next = new URLSearchParams(filter)
    if (key !== 'page') next.delete('page')
    if (value) next.set(key,value)
    else next.delete(key)
    setFilter(next)
  }
  return <section className="surface table-wrap">
    <div className="table-title"><h2>Talep listesi</h2><Link className="button primary" to="/panel/talepler/yeni">Yeni talep</Link></div>
    <div className="table-title mobile-filter-row"><button className="mobile-filter" aria-expanded={mobile} onClick={() => setMobile(!mobile)}>Filtreler</button></div>
    <div className={'filters ' + (mobile ? 'shown' : '')}>
      <label>Müşteri<select value={filter.get('customer') ?? ''} onChange={event => change('customer',event.target.value)}>
        <option value="">Tüm müşteriler</option>{options.customers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>Dönem<select value={filter.get('period') ?? ''} onChange={event => change('period',event.target.value)}>
        <option value="">Tüm dönemler</option>{options.periods.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>Durum<select value={filter.get('status') ?? ''} onChange={event => change('status',event.target.value)}>
        <option value="">Tüm durumlar</option>{Object.entries(requestLabels).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      {filter.size > 0 && <button onClick={() => setFilter({})}>Filtreleri temizle</button>}
    </div>
    {result?.error ? <div className="external-card"><ErrorText value={result.error} /><button onClick={() => setRetry(value => value + 1)}>Tekrar dene</button></div>
      : !result?.value ? <p className="empty" role="status">Talepler yükleniyor…</p>
        : result.value.requests.length ? <table><thead><tr><th>Müşteri / Tesis</th><th>Dönem</th><th>Son tarih</th><th>Durum</th><th>Kabul edilen</th></tr></thead>
          <tbody>{result.value.requests.map(row => <tr key={row.id}>
            <td data-label="Müşteri / Tesis"><Link to={'/panel/talepler/' + row.id}>{row.customer}</Link><small>{row.facility}</small></td>
            <td data-label="Dönem">{row.period}</td><td data-label="Son tarih">{date(row.dueDate)}</td>
            <td data-label="Durum"><div className="badges"><Badge>{requestLabels[row.status]}</Badge>{row.overdue && <Badge>Gecikti</Badge>}</div></td>
            <td data-label="Kabul edilen">{row.accepted} / {row.itemCount}</td>
          </tr>)}</tbody></table> : <p className="empty">Gösterilecek talep yok.</p>}
    {result?.value && (page > 1 || result.value.total > 25) && <div className="actions panel-pagination">
      <button disabled={page <= 1} onClick={() => change('page',String(page - 1))}>Önceki</button>
      <button disabled={page * 25 >= result.value.total} onClick={() => change('page',String(page + 1))}>Sonraki</button>
    </div>}
  </section>
}

function ItemEditor({ items,products,update }: { items:EditableItem[]; products:Entry[]; update:(items:EditableItem[]) => void }) {
  function patch(key: string,values: Partial<EditableItem>) {
    update(items.map(item => item.key === key ? { ...item,...values } : item))
  }
  return <fieldset><legend>Belge kalemleri</legend>
    {items.map((item,index) => <div className="request-item-editor" key={item.key}>
      <label>Belge adı {index + 1}<input required maxLength={200} value={item.name} onChange={event => patch(item.key,{ name:event.target.value })} /></label>
      <label>Kapsam {index + 1}<select value={item.productId ?? ''} onChange={event => patch(item.key,{ productId:event.target.value || null })}>
        <option value="">Tesis kapsamı</option>{products.map(product => <option key={product.id} value={product.id}>{product.name}</option>)}
      </select></label>
      <button type="button" aria-label={'Belge kalemi ' + (index + 1) + ' kaldır'} onClick={() => update(items.filter(row => row.key !== item.key))}>Kaldır</button>
    </div>)}
    <button type="button" disabled={items.length >= 100} onClick={() => update([...items,emptyItem()])}>Belge kalemi ekle</button>
  </fieldset>
}
const itemInput = (items: EditableItem[]) => items.map(item => ({ name:item.name.trim(),productId:item.productId }))

function NewDraft({ options,onExpired }: { options:Options; onExpired:() => void }) {
  const navigate = useNavigate()
  const [customer,setCustomer] = useState('')
  const [facility,setFacility] = useState('')
  const [items,setItems] = useState<EditableItem[]>([])
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const facilities = options.facilities.filter(entry => entry.customerId === customer)
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setBusy(true); setError('')
    try {
      const result = await api<{ id:string }>('/requests',json('POST',{
        customerId:customer,facilityId:facility,periodId:fields.get('period'),dueDate:fields.get('due'),items:itemInput(items),
      }))
      navigate('/panel/talepler/' + result.id,{ replace:true })
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired()
      else setError(errorMessage(error))
    } finally { setBusy(false) }
  }
  return <section className="surface external-card"><h2>Yeni belge talebi</h2>
    <form onSubmit={event => void create(event)}>
      <fieldset disabled={busy} className="request-form"><legend>Talep bilgileri</legend>
        <label>Müşteri<select required value={customer} onChange={event => { setCustomer(event.target.value); setFacility(''); setItems(items.map(item => ({ ...item,productId:null }))) }}>
          <option value="">Müşteri seçin</option>{options.customers.filter(item => !item.archivedAt).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label>Tesis<select required value={facility} onChange={event => { setFacility(event.target.value); setItems(items.map(item => ({ ...item,productId:null }))) }}>
          <option value="">Tesis seçin</option>{facilities.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label>Dönem<select required name="period"><option value="">Dönem seçin</option>{options.periods.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Son tarih<input required name="due" type="date" /></label>
        <ItemEditor items={items} products={facilities.find(item => item.id === facility)?.products ?? []} update={setItems} />
      </fieldset>
      <ErrorText value={error} /><button className="primary" disabled={busy}>Taslak oluştur</button>
    </form>
  </section>
}

function RequestDetail({ id,options,onExpired }: { id:string; options:Options; onExpired:() => void }) {
  const [version,setVersion] = useState(0)
  const result = useResult<Detail>('/requests/' + encodeURIComponent(id),onExpired,version,true)
  const request = result?.value
  const [draftItems,setDraftItems] = useState<EditableItem[]>()
  const [email,setEmail] = useState<string>()
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [notice,setNotice] = useState('')
  async function action(path: string,method:string,body:object | undefined,success:string) {
    setBusy(true); setError(''); setNotice('')
    try {
      await api('/requests/' + id + '/' + path,body ? json(method,body) : { method })
      setVersion(value => value + 1)
      setDraftItems(undefined)
      setNotice(success)
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired()
      else setError(errorMessage(error))
    } finally { setBusy(false) }
  }
  if (result?.error) return <><ErrorText value={result.error} /><Link to="/panel/talepler">Taleplere dön</Link></>
  if (!request) return <p role="status">Talep yükleniyor…</p>
  const invitation = request.invitations[0]
  const currentEmail = email ?? invitation?.email ?? ''
  const draft = request.status === 'draft'
  const products = options.facilities.find(entry => entry.id === request.facilityId)?.products ?? []
  return <><Link className="back" to="/panel/talepler">← Talepler</Link>
    <section className="surface external-card panel-space">
      <h2>{request.customer} · {request.facility}</h2>
      <p className="muted">{request.period} · Son tarih {date(request.dueDate)} · {request.accepted} / {request.itemCount} kabul edildi</p>
      <div className="badges"><Badge>{requestLabels[request.status]}</Badge>{request.overdue && <Badge>Gecikti</Badge>}</div>
      {request.archived && <p className="notice">Arşivlenmiş müşterinin talebi salt okunurdur.</p>}
    </section>
    <section className="surface external-card panel-space"><h2>Belge kalemleri</h2>
      {!draftItems && <ul className="internal-items">{request.items.map(item => <li key={item.id}><strong>{item.name}</strong>
        <small>{item.scope === 'facility' ? 'Tesis kapsamı' : products.find(product => product.id === item.productId)?.name}</small>
        <Badge>{itemLabel(item.status)}</Badge>{item.reason && <p className="notice">{item.reason}</p>}</li>)}</ul>}
      {!request.items.length && !draftItems && <p>Henüz belge kalemi yok.</p>}
      {draft && !request.archived && (draftItems ? <form onSubmit={event => {
        event.preventDefault(); void action('items','PUT',{ items:itemInput(draftItems) },'Belge kalemleri kaydedildi.')
      }}><ItemEditor items={draftItems} products={products} update={setDraftItems} />
        <div className="actions"><button className="primary" disabled={busy}>Kalemleri kaydet</button><button type="button" onClick={() => setDraftItems(undefined)}>Vazgeç</button></div>
      </form> : <button onClick={() => setDraftItems(request.items.map(item => ({ key:item.id,name:item.name,productId:item.productId })))}>Kalemleri düzenle</button>)}
    </section>
    <section className="surface external-card"><h2>Üretici daveti</h2>
      {invitation && <div className="panel-space">
        <p>{invitation.email} · {invitation.active ? 'Geçerli' : invitation.revokedAt ? 'İptal edildi' : 'Süresi doldu'}</p>
        <small>Bitiş {date(invitation.expiresAt)}</small>
        <p role="status">{invitation.mailStatus ? mailLabels[invitation.mailStatus] : 'Gönderim kaydı yok'}</p>
      </div>}
      {!request.archived && <form onSubmit={event => {
        event.preventDefault()
        void action(draft ? 'open' : 'invitation/renew','POST',{ email:currentEmail },'Davet e-postası sıraya alındı.')
      }}>
        <label>Üretici e-postası<input required type="email" maxLength={254} value={currentEmail} onChange={event => setEmail(event.target.value)} /></label>
        {draft && !request.items.length && <p>Talebi açmak için önce belge kalemi ekleyin.</p>}
        <div className="actions"><button className="primary" disabled={busy || !!draftItems || (draft && !request.items.length)}>
          {draft ? 'Talebi aç ve daveti sıraya al' : invitation ? 'Bağlantıyı yenile' : 'Yeni davet oluştur'}
        </button>{invitation?.active && <button type="button" disabled={busy} onClick={() => void action('invitation/revoke','POST',undefined,'Davet iptal edildi.')}>Daveti iptal et</button>}</div>
      </form>}
      <ErrorText value={error} />{notice && <p role="status">{notice}</p>}
    </section>
  </>
}
