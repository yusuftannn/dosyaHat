import { useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useMatch, useNavigate, useSearchParams } from 'react-router-dom'
import { api, ApiError, errorMessage, json } from './api'
import { Badge, date, ErrorText, StatusPanel, useFieldErrors } from './ui'
import { VersionHistory, type FileVersion } from './version-history'
import { itemLabel, requestLabels, type RequestRow as Row } from './request-status'
import { metricLabels } from './dashboard'
import type { RequestMetric } from '../shared/request-metrics.js'
import { useResult } from './use-result'
import { ReviewActions } from './review-actions'
import { DeliveryPanel } from './delivery-panel'

type Entry = { id:string; name:string }
type Options = { customers:(Entry & { archivedAt:string | null })[];
  facilities:(Entry & { customerId:string; products:Entry[] })[]; periods:Entry[] }
type Item = { id:string; name:string; scope:'facility'|'product'; productId:string | null; status:string | null; reason:string | null; versions?:FileVersion[] | null }
type Invitation = { id:string; email:string; active:boolean; revokedAt:string | null; expiresAt:string;
  mailStatus:'queued'|'sent'|'failed'|'cancelled'|null }
type Detail = Omit<Row,'pendingReview'|'readyForDelivery'> & { items:Item[]; invitations:Invitation[];
  history:{ id:string;action:string;actorKind:string;actor:string|null;time:string;reason:string|null;record:string|null }[] }
type EditableItem = { key:string; name:string; productId:string | null }
const mailLabels = { queued:'Sırada',sent:'SMTP’ye iletildi',failed:'Gönderilemedi',cancelled:'Gönderim iptal edildi' }
const emptyItem = (): EditableItem => ({ key:crypto.randomUUID(),name:'',productId:null })

const actionLabels:Record<string,string> = {
  'file.accepted':'Sürüm kabul edildi','file.revision_requested':'Revizyon istendi','file.uploaded':'Sürüm yüklendi',
  'file.download_started':'Sürüm indirmesi başladı','package.published':'Paket yayımlandı',
  'package.revoked':'Paket paylaşımı iptal edildi','package.download_started':'Alıcı indirmesi başladı',
  'request.created':'Talep oluşturuldu','request.opened':'Talep açıldı','request.items_updated':'Belge kalemleri güncellendi',
  'invitation.queued':'Davet sıraya alındı','invitation.revoked':'Davet iptal edildi',
}
const eventTime = new Intl.DateTimeFormat('tr-TR',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Istanbul'})

export function InternalRequests({ onExpired }: { onExpired: () => void }) {
  const create = useMatch('/panel/talepler/yeni')
  const detail = useMatch('/panel/talepler/:id')
  const [retry,setRetry] = useState(0)
  const options = useResult<Options>('/request-options',onExpired,retry)
  if (options?.error) return <><ErrorText value={options.error} /><button onClick={() => setRetry(value => value + 1)}>Tekrar dene</button></>
  if (!options?.value) return <StatusPanel loading>Talep seçenekleri yükleniyor…</StatusPanel>
  return create ? <NewDraft options={options.value} onExpired={onExpired} />
    : detail?.params.id ? <RequestDetail key={detail.params.id} id={detail.params.id} options={options.value} onExpired={onExpired} />
      : <RequestList options={options.value} onExpired={onExpired} />
}

const pageSize = 25

function RequestList({ options,onExpired }: { options:Options; onExpired:() => void }) {
  const { search } = useLocation()
  const [filter,setFilter] = useSearchParams()
  const [mobile,setMobile] = useState(false)
  const [retry,setRetry] = useState(0)
  const result = useResult<{ requests:Row[]; total:number }>('/requests?' + filter,onExpired,retry)
  const page = Number(filter.get('page') ?? 1)
  const total = result?.value?.total ?? 0
  const pageCount = Math.max(1,Math.ceil(total / pageSize))
  const applied = [
    { key:'customer', label:'Müşteri', value:options.customers.find(item => item.id === filter.get('customer'))?.name },
    { key:'period', label:'Dönem', value:options.periods.find(item => item.id === filter.get('period'))?.name },
    { key:'status', label:'Durum', value:requestLabels[filter.get('status') as keyof typeof requestLabels] },
    { key:'overdue', label:'Son tarih filtresi', value:'Yalnızca gecikenler' },
    { key:'metric', label:'Gösterge', value:metricLabels[filter.get('metric') as RequestMetric] },
  ].filter(item => filter.has(item.key))
  function change(key: string,value: string) {
    const next = new URLSearchParams(filter)
    if (key !== 'page') next.delete('page')
    if (value) next.set(key,value)
    else next.delete(key)
    setFilter(next)
  }
  function clearFilters() {
    const next = new URLSearchParams(filter)
    applied.forEach(item => next.delete(item.key))
    next.delete('page')
    setFilter(next)
  }
  return <section className="surface table-wrap live-requests" aria-labelledby="request-list-title">
    <div className="table-title list-header">
      <div><h2 id="request-list-title">Talep listesi</h2>{result?.value && <p className="muted">{result.value.total} talep</p>}</div>
      <Link className="button primary" to={'/panel/talepler/yeni' + search}><span aria-hidden="true">＋ </span>Yeni talep</Link>
    </div>
    <div className="list-toolbar">
    <button className="mobile-filter" type="button" aria-expanded={mobile} aria-controls="request-filters" onClick={() => setMobile(!mobile)}>
      Filtreler{applied.length ? ' (' + applied.length + ')' : ''}
    </button>
    <div id="request-filters" className={'filters ' + (mobile ? 'shown' : '')}>
      <label>Müşteri<select value={filter.get('customer') ?? ''} onChange={event => change('customer',event.target.value)}>
        <option value="">Tüm müşteriler</option>{options.customers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>Dönem<select value={filter.get('period') ?? ''} onChange={event => change('period',event.target.value)}>
        <option value="">Tüm dönemler</option>{options.periods.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>Durum<select value={filter.get('status') ?? ''} onChange={event => change('status',event.target.value)}>
        <option value="">Tüm durumlar</option>{Object.entries(requestLabels).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>Son tarih filtresi<select value={filter.get('overdue') ?? ''} onChange={event => change('overdue',event.target.value)}>
        <option value="">Tüm son tarihler</option><option value="true">Yalnızca gecikenler</option>
      </select></label>
      <label>Aktif müşteri iş akışı<select value={filter.get('metric') ?? ''} onChange={event => change('metric',event.target.value)}>
        <option value="">Tümü</option>
        <option value="review">İnceleme bekleyen</option>
        <option value="delivery">Teslimata hazır</option>
        <option value="overdue">Gecikenler</option>
      </select></label>
      <label>Sırala<select value={filter.get('sort') ?? 'due-desc'} onChange={event => change('sort',event.target.value)}>
        <option value="due-desc">Son tarih · uzak tarih önce</option><option value="due-asc">Son tarih · erken tarih önce</option>
      </select></label>
    </div>
    {applied.length > 0 && <div className="applied-filters" aria-label="Uygulanan filtreler">
      {applied.map(item => <button type="button" key={item.key} className="filter-chip"
        aria-label={item.label + ' filtresini kaldır' + (item.value ? ', ' + item.value : '')} onClick={() => change(item.key,'')}>
        {item.label}{item.value && ' · ' + item.value} <span aria-hidden="true">×</span>
      </button>)}
      <button className="text-button" onClick={clearFilters}>Filtreleri temizle</button>
    </div>}
    </div>
    {result?.error ? <div className="external-card"><ErrorText value={result.error} /><button onClick={() => setRetry(value => value + 1)}>Tekrar dene</button></div>
      : !result?.value ? <StatusPanel loading>Talepler yükleniyor…</StatusPanel>
        : result.value.requests.length ? <table className="request-table" aria-labelledby="request-list-title">
          <thead><tr><th scope="col">Müşteri / Tesis</th><th scope="col">Durum</th><th scope="col">Son tarih</th><th scope="col">Dönem</th><th scope="col">Kabul edilen</th><th scope="col"><span className="sr-only">İşlem</span></th></tr></thead>
          <tbody>{result.value.requests.map(row => <tr key={row.id}>
            <td className="request-identity" data-label="Müşteri / Tesis"><Link to={'/panel/talepler/' + row.id + search}>{row.customer}</Link><small>{row.facility}</small></td>
            <td className="request-state" data-label="Durum"><div className="badges"><Badge>{requestLabels[row.status]}</Badge>{row.overdue && <Badge>Gecikti</Badge>}
              {!row.archived && row.pendingReview && <Badge>İnceleme bekliyor</Badge>}
              {!row.archived && row.readyForDelivery && <Badge>Teslimata hazır belge var</Badge>}</div></td>
            <td data-label="Son tarih"><time dateTime={row.dueDate}>{date(row.dueDate)}</time></td>
            <td data-label="Dönem">{row.period}</td>
            <td data-label="Kabul edilen"><span className="numeric">{row.accepted} / {row.itemCount}</span></td>
            <td className="request-row-action"><Link className="button" aria-label={row.customer + ', ' + row.facility + ' talebinin detayı'} to={'/panel/talepler/' + row.id + search}>Detay <span aria-hidden="true">→</span></Link></td>
          </tr>)}</tbody></table> : <StatusPanel>
            {page > 1 ? 'Bu sayfada talep yok.' : applied.length ? 'Filtrelere uygun talep bulunamadı.' : 'Henüz talep oluşturulmadı.'}
          </StatusPanel>}
    {result?.value && (page > 1 || pageCount > 1) && <nav className="actions panel-pagination" aria-label="Talep sayfaları">
      {page > pageCount ? <button onClick={() => change('page','')}>İlk sayfaya dön</button> : <>
        <button disabled={page <= 1} onClick={() => change('page',String(page - 1))}>Önceki</button>
        <span className="muted numeric" aria-current="page">Sayfa {page} / {pageCount}</span>
        <button disabled={page >= pageCount} onClick={() => change('page',String(page + 1))}>Sonraki</button>
      </>}
    </nav>}
  </section>
}

function ItemEditor({ items,products,update,validation }: { items:EditableItem[]; products:Entry[]; update:(items:EditableItem[]) => void;
  validation:ReturnType<typeof useFieldErrors> }) {
  function patch(key: string,values: Partial<EditableItem>) {
    update(items.map(item => item.key === key ? { ...item,...values } : item))
  }
  return <fieldset className="document-form"><legend>Belge kalemleri</legend>
    {items.map((item,index) => <div className="request-item-editor" key={item.key}>
      <div><label>Belge adı {index + 1}<input {...validation.field(item.key)} required pattern=".*\S.*" maxLength={200}
        data-invalid="Belge adını girin." value={item.name} onChange={event => patch(item.key,{ name:event.target.value })} /></label>
        {validation.error(item.key)}</div>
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
  const { search } = useLocation()
  const [customer,setCustomer] = useState('')
  const [facility,setFacility] = useState('')
  const [items,setItems] = useState<EditableItem[]>([])
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const validation = useFieldErrors('draft')
  const facilities = options.facilities.filter(entry => entry.customerId === customer)
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setBusy(true); setError('')
    try {
      const result = await api<{ id:string }>('/requests',json('POST',{
        customerId:customer,facilityId:facility,periodId:fields.get('period'),dueDate:fields.get('due'),items:itemInput(items),
      }))
      navigate('/panel/talepler/' + result.id + search,{ replace:true })
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired()
      else setError(errorMessage(error))
    } finally { setBusy(false) }
  }
  return <><Link className="back" to={'/panel/talepler' + search}>← Talepler</Link>
    <section className="surface external-card draft-card"><h2>Yeni belge talebi</h2>
    <form aria-busy={busy} onInvalid={validation.invalid} onSubmit={event => void create(event)}>
      <fieldset disabled={busy} className="request-form"><legend>Talep bilgileri</legend>
        <div><label>Müşteri<select {...validation.field('customer')} required data-invalid="Bir müşteri seçin." value={customer} onChange={event => { setCustomer(event.target.value); setFacility(''); setItems(items.map(item => ({ ...item,productId:null }))) }}>
          <option value="">Müşteri seçin</option>{options.customers.filter(item => !item.archivedAt).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>{validation.error('customer')}</div>
        <div><label>Tesis<select {...validation.field('facility')} required data-invalid="Seçilen müşterinin tesisini seçin." value={facility} onChange={event => { setFacility(event.target.value); setItems(items.map(item => ({ ...item,productId:null }))) }}>
          <option value="">Tesis seçin</option>{facilities.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>{validation.error('facility')}</div>
        <div><label>Dönem<select {...validation.field('period')} required data-invalid="Bir dönem seçin."><option value="">Dönem seçin</option>{options.periods.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>{validation.error('period')}</div>
        <div><label>Son tarih<input {...validation.field('due')} required type="date" data-invalid="Geçerli bir son tarih girin." /></label>{validation.error('due')}</div>
      </fieldset>
      <ItemEditor items={items} products={facilities.find(item => item.id === facility)?.products ?? []} update={setItems} validation={validation} />
      <ErrorText value={error} /><div className="actions"><button className="primary" disabled={busy}>{busy ? 'Taslak kaydediliyor…' : 'Taslak oluştur'}</button><Link className="button" to={'/panel/talepler' + search}>Vazgeç</Link></div>
    </form>
  </section></>
}

function RequestDetail({ id,options,onExpired }: { id:string; options:Options; onExpired:() => void }) {
  const { search } = useLocation()
  const [version,setVersion] = useState(0)
  const result = useResult<Detail>('/requests/' + encodeURIComponent(id),onExpired,version,true)
  const request = result?.value
  const [draftItems,setDraftItems] = useState<EditableItem[]>()
  const [query,setQuery] = useState('')
  const [status,setStatus] = useState('')
  const [showHistory,setShowHistory] = useState(false)
  const [email,setEmail] = useState<string>()
  const [busy,setBusy] = useState('')
  const pending = useRef(false)
  const [feedback,setFeedback] = useState<{ target:'items'|'invitation'; error?:string; notice?:string }>()
  const itemValidation = useFieldErrors('items')
  const inviteValidation = useFieldErrors('invite')
  async function action(path: string,method:string,body:object | undefined,success:string) {
    if (pending.current) return
    pending.current = true
    const target = path === 'items' ? 'items' : 'invitation'
    setBusy(path); setFeedback(undefined)
    try {
      await api('/requests/' + id + '/' + path,body ? json(method,body) : { method })
      setVersion(value => value + 1)
      setDraftItems(undefined)
      if (target === 'items') { setQuery(''); setStatus('') }
      setFeedback({ target,notice:success })
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired()
      else if (body && target === 'invitation' && error instanceof ApiError && error.status === 400) inviteValidation.set('email',errorMessage(error))
      else setFeedback({ target,error:errorMessage(error) })
    } finally { pending.current = false; setBusy('') }
  }
  if (result?.error) return <><ErrorText value={result.error} /><Link to={'/panel/talepler' + search}>Taleplere dön</Link></>
  if (!request) return <StatusPanel loading>Talep yükleniyor…</StatusPanel>
  const invitation = request.invitations[0]
  const currentEmail = email ?? invitation?.email ?? ''
  const draft = request.status === 'draft'
  const products = options.facilities.find(entry => entry.id === request.facilityId)?.products ?? []
  const productNames = new Map(products.map(product => [product.id,product.name]))
  const scopeName = (item:Item) => item.scope === 'facility' ? 'Tesis kapsamı' : productNames.get(item.productId ?? '') ?? 'Ürün kapsamı'
  const term = query.trim().toLocaleLowerCase('tr-TR')
  const statuses = [null,'in_review','revision_requested','accepted']
  const visibleItems = request.items.filter(item =>
    (!status || itemLabel(item.status) === status) &&
    (item.name + ' ' + scopeName(item)).toLocaleLowerCase('tr-TR').includes(term))
  const history = request.history ?? []
  return <><Link className="back" to={'/panel/talepler' + search}>← Talepler</Link>
    <section className="surface external-card panel-space detail-summary">
      <div className="section-heading"><div><h2>{request.customer}</h2>
        <p className="muted">{request.facility}</p></div>
        <div className="badges"><Badge>{requestLabels[request.status]}</Badge>{request.overdue && <Badge>Gecikti</Badge>}</div>
      </div>
      <dl className="info-grid"><div><dt>Dönem</dt><dd>{request.period}</dd></div>
        <div><dt>Son tarih</dt><dd><time dateTime={request.dueDate}>{date(request.dueDate)}</time></dd></div>
        <div className="acceptance"><dt>Kabul edilen kalem</dt><dd className="numeric">{request.accepted} / {request.itemCount}
          <progress aria-label="Kabul edilen kalem" max={request.itemCount || 1} value={request.accepted}/></dd></div>
      </dl>
      <nav className="request-links" aria-label="Talep bölümleri">
        <a href="#request-items">Belgeler</a><a href="#request-invitation">Üretici daveti</a>
        <a href="#request-delivery">Teslim paketleri</a><a href="#request-history">İşlem geçmişi</a>
      </nav>
      {request.archived && <p className="notice">Arşivlenmiş müşterinin talebi salt okunurdur.</p>}
    </section>
    <div className="live-detail-grid">
    <section id="request-items" tabIndex={-1} className="surface external-card detail-items">
      <div className="section-heading"><h2>Belge kalemleri</h2>
        {draft && !request.archived && !draftItems && <button disabled={!!busy} onClick={() => { itemValidation.clear(); setDraftItems(request.items.map(item => ({ key:item.id,name:item.name,productId:item.productId }))) }}>Kalemleri düzenle</button>}
      </div>
      {!draftItems && request.items.length > 0 && <>
        <div className="item-filters">
          <input type="search" aria-label="Belge veya kapsam ara" placeholder="Belge veya kapsam ara" value={query} onChange={event=>setQuery(event.target.value)}/>
          <select aria-label="Belge durumu" value={status} onChange={event=>setStatus(event.target.value)}>
            <option value="">Tüm durumlar ({request.items.length})</option>
            {statuses.map(value => <option key={itemLabel(value)} value={itemLabel(value)}>{itemLabel(value)} ({request.items.filter(item=>itemLabel(item.status)===itemLabel(value)).length})</option>)}
          </select>
        </div>
        {(query || status) && <div className="section-heading filter-result"><small role="status">{visibleItems.length ? visibleItems.length + ' kalem gösteriliyor' : 'Eşleşen belge bulunamadı.'}</small>
          <button onClick={()=>{setQuery('');setStatus('')}}>Filtreleri temizle</button></div>}
      </>}
      {!draftItems && visibleItems.length > 0 && <ul className="internal-items">{visibleItems.map(item => <li key={item.id}><div className="section-heading"><div><strong>{item.name}</strong>
        <small>{scopeName(item)}</small></div>
        <Badge>{itemLabel(item.status)}</Badge></div><VersionHistory request={request.id} versions={item.versions} />
        <ReviewActions request={request.id} item={item.id} version={item.versions?.[0]?.id}
          enabled={!request.archived&&request.status==='open'&&item.versions?.[0]?.status==='in_review'}
          onChange={()=>setVersion(value=>value+1)} onExpired={onExpired}/></li>)}</ul>}
      {!request.archived && visibleItems.some(item=>item.status==='in_review')&&
        <small>Kabul edildi, danışmanın belge iş akışı onayıdır.</small>}
      {!request.items.length && !draftItems && <StatusPanel>Henüz belge kalemi yok.</StatusPanel>}
      {draft && !request.archived && draftItems && <form aria-busy={busy === 'items'} onInvalid={itemValidation.invalid} onSubmit={event => {
        event.preventDefault(); void action('items','PUT',{ items:itemInput(draftItems) },'Belge kalemleri kaydedildi.')
      }}><ItemEditor items={draftItems} products={products} update={setDraftItems} validation={itemValidation} />
        <div className="actions"><button className="primary" disabled={!!busy}>{busy === 'items' ? 'Kaydediliyor…' : 'Kalemleri kaydet'}</button><button type="button" disabled={!!busy} onClick={() => setDraftItems(undefined)}>Vazgeç</button></div>
      </form>}
      {feedback?.target === 'items' && <><ErrorText value={feedback.error ?? ''} />{feedback.notice && <p className="success-message" role="status">{feedback.notice}</p>}</>}
    </section>
    <section id="request-invitation" tabIndex={-1} className="surface external-card invite-card"><h2>Üretici daveti</h2>
      {request.archived && !invitation && <StatusPanel>Davet kaydı yok.</StatusPanel>}
      {invitation && <div className="invite-summary">
        <div className="section-heading"><strong>{invitation.email}</strong><Badge>{invitation.active ? 'Geçerli' : invitation.revokedAt ? 'İptal edildi' : 'Süresi doldu'}</Badge></div>
        <dl className="invite-info"><div><dt>Bağlantı bitişi</dt><dd>{date(invitation.expiresAt)}</dd></div>
          <div><dt>E-posta gönderimi</dt><dd role="status">{invitation.mailStatus ? <Badge>{mailLabels[invitation.mailStatus]}</Badge> : 'Gönderim kaydı yok'}</dd></div></dl>
      </div>}
      {!request.archived && <form aria-busy={!!busy && busy !== 'items'} onInvalid={inviteValidation.invalid} onSubmit={event => {
        event.preventDefault()
        void action(draft ? 'open' : 'invitation/renew','POST',{ email:currentEmail },'Davet e-postası sıraya alındı.')
      }}>
        <div><label>Üretici e-postası<input {...inviteValidation.field('email')} required type="email" maxLength={254}
          data-invalid="Geçerli bir üretici e-posta adresi girin." value={currentEmail} onChange={event => setEmail(event.target.value)} /></label>{inviteValidation.error('email')}</div>
        {draft && !request.items.length && <p className="muted">Talebi açmak için önce belge kalemi ekleyin.</p>}
        {invitation?.active && <p className="muted">Yenileme veya iptal, mevcut bağlantıyı ve üretici erişimini kapatır.</p>}
        <div className="actions"><button className="primary" disabled={!!busy || !!draftItems || (draft && !request.items.length)}>
          {busy === 'open' || busy === 'invitation/renew' ? 'Davet sıraya alınıyor…' : draft ? 'Talebi aç ve daveti sıraya al' : invitation ? 'Bağlantıyı yenile' : 'Yeni davet oluştur'}
        </button>{invitation?.active && <button className="danger-button" type="button" disabled={!!busy} onClick={() => void action('invitation/revoke','POST',undefined,'Davet iptal edildi.')}>{busy === 'invitation/revoke' ? 'İptal ediliyor…' : 'Daveti iptal et'}</button>}</div>
      </form>}
      {feedback?.target === 'invitation' && <><ErrorText value={feedback.error ?? ''} />{feedback.notice && <p className="success-message" role="status">{feedback.notice}</p>}</>}
    </section></div>
    <DeliveryPanel request={request.id} status={request.status} archived={request.archived} items={request.items}
      onExpired={onExpired} refresh={()=>setVersion(value=>value+1)}/>
    <section id="request-history" tabIndex={-1} className="surface external-card"><div className="section-heading"><h2>İşlem geçmişi</h2>
      {history.length > 5 && <button aria-expanded={showHistory} aria-controls="history-events" onClick={()=>setShowHistory(!showHistory)}>
        {showHistory ? 'İlk 5 kaydı göster' : 'Tümünü göster (' + history.length + ')'}</button>}</div>
      <ul className="history-events" id="history-events">{(showHistory ? history : history.slice(0,5)).map(event=><li key={event.id}>
        <strong>{actionLabels[event.action]??event.action}</strong>
        {event.record&&<p>{event.record}</p>}
        <small>{event.actor ?? (event.actorKind==='invitation'?'Davetli kullanıcı':'Sistem')} · {eventTime.format(new Date(event.time))}</small>
        {event.reason&&<p>{event.reason}</p>}
      </li>)}</ul>
      {!request.history?.length&&<StatusPanel>Henüz işlem kaydı yok.</StatusPanel>}
    </section>
  </>
}
