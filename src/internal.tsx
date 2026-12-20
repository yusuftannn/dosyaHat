import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, Navigate, NavLink, useLocation, useMatch, useNavigate } from 'react-router-dom'
import { Badge, ErrorText, Heading, NavIcon, Sidebar, StatusPanel, useFieldErrors } from './ui'
import { api, ApiError, errorMessage, json } from './api'
import { InternalRequests } from './requests'
import { Dashboard } from './dashboard'

type Workspace = { id: string; name: string; role: 'admin' | 'consultant' }
type Session = { activeWorkspace: Workspace | null; workspaces: Workspace[] }
type Customer = { id: string; name: string; archivedAt: string | null }
type Plan = {plan:string; capacity:number}
type Change = {operator_ref:string; created_at:string; details:{previous:Plan|null; next:Plan}}
const showPlan = (p:Plan|null) => p ? p.plan+' ('+p.capacity+')' : 'Plansız'
type CustomerPage = { subscription?: {plan:string|null; capacity:number|null; used:number; history:Change[]}|null; customers: Customer[]; total: number }

export function Login() {
  const location = useLocation()
  const navigate = useNavigate()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [visible, setVisible] = useState(false)
  const validation = useFieldErrors('login')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    setBusy(true)
    setError('')
    try {
      await api('/session/login', json('POST', { email: fields.get('email'), password: fields.get('password') }))
      form.reset()
      navigate('/panel', { replace: true })
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  return <main className="external auth-page">
    <Link to="/giris" className="external-brand"><span className="brand-mark" aria-hidden="true">D</span> DosyaHat</Link>
    <Heading title="Danışmanlık ekibi girişi" />
    <section className="surface external-card">
      {location.state?.expired && <p className="notice" role="status">Oturum bulunamadı veya süresi doldu. Yeniden giriş yapın.</p>}
      <form aria-busy={busy} onInvalid={validation.invalid} onSubmit={event => void submit(event)}>
        <div><label>E-posta<input {...validation.field('email')} type="email" autoComplete="username" required maxLength={254} data-invalid="Geçerli bir e-posta adresi girin." /></label>{validation.error('email')}</div>
        <div className="password-field">
          <label htmlFor="login-password">Parola</label>
          <div>
            <input id="login-password" {...validation.field('password')} type={visible ? 'text' : 'password'} autoComplete="current-password" required maxLength={128} data-invalid="Parolanızı girin." />
            <button type="button" className="text-button" onClick={() => setVisible(!visible)}>
              {visible ? 'Gizle' : 'Göster'}
            </button>
          </div>
          {validation.error('password')}
        </div>
        <ErrorText value={error} />
        <button className="primary" disabled={busy}>{busy ? 'Giriş yapılıyor…' : 'Giriş yap'}</button>
      </form>
    </section>
  </main>
}

export function InternalPanel() {
  const [session, setSession] = useState<Session>()
  const [initializing, setInitializing] = useState(true)
  const [expired, setExpired] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const [portfolioKey, setPortfolioKey] = useState(0)
  const navigate = useNavigate()
  const detail = useMatch('/panel/musteri/:id')
  const requests = useMatch('/panel/talepler/*')
  const dashboard = useMatch('/panel')
  const expire = useCallback(() => setExpired(true), [])

  useEffect(() => {
    const controller = new AbortController()
    api<Session>('/session', { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setSession(value)
    }).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) setExpired(true)
      else setError(errorMessage(error))
    }).finally(() => {
      if (!controller.signal.aborted) setInitializing(false)
    })
    return () => controller.abort()
  }, [reload])

  async function changeSession(workspace?: string) {
    setBusy(true)
    setError('')
    try {
      if (workspace) {
        setSession(await api<Session>('/session/workspace', json('PUT', { workspaceId: workspace })))
        navigate('/panel', { replace: true })
      } else {
        await api('/session/logout', { method: 'POST' })
        setSession(undefined)
        navigate('/giris', { replace: true })
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setExpired(true)
      else if (error instanceof ApiError && error.status === 404) setError(errorMessage(error))
      else {
        // A lost response may follow a successful change. Reload the server session first.
        setSession(undefined)
        setError(errorMessage(error))
      }
    } finally {
      setPortfolioKey(value => value + 1)
      setBusy(false)
    }
  }
  if (expired) return <Navigate to="/giris" replace state={{ expired: true }} />
  const active = session?.activeWorkspace
  return <div className="layout">
    <Sidebar label="Danışmanlık paneli" brand={<Link to="/panel" className="brand"><span aria-hidden="true">D</span> DosyaHat</Link>}>
      <NavLink to="/panel" end><NavIcon name="dashboard" />Operasyon</NavLink>
      <NavLink to="/panel/portfoy" className={({ isActive }) => isActive || detail ? "active" : ""}><NavIcon name="customers" />Müşteri portföyü</NavLink>
      <NavLink to="/panel/talepler"><NavIcon name="requests" />Talepler</NavLink>
    </Sidebar>
    <main>
      <Heading title={active ? requests ? 'Belge talepleri' : dashboard ? 'Operasyon' : 'Müşteri portföyü' : 'Çalışma alanı'} context={active
        ? active.name + ' · ' + (active.role === 'admin' ? 'Danışmanlık firması yöneticisi' : 'Danışman') : undefined}>
        {session && <button disabled={busy} onClick={() => void changeSession()}>Çıkış yap</button>}
      </Heading>
      {session && !busy && (session.workspaces.length > 1 || !active) && <section className="surface external-card panel-space">
        {session.workspaces.length > 0 ? <label>Çalışma alanı<select value={active?.id ?? ''} onChange={event => {
          if (event.target.value) void changeSession(event.target.value)
        }}>
          <option value="" disabled>Çalışma alanı seçin</option>
          {session.workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
        </select></label> : <p>Bu hesaba atanmış çalışma alanı yok.</p>}
      </section>}
      <ErrorText value={error} />
      {initializing || busy ? <StatusPanel loading>Oturum yükleniyor…</StatusPanel>
        : !session ? <button onClick={() => { setError(''); setInitializing(true); setReload(value => value + 1) }}>Tekrar dene</button>
          : active && (dashboard ? <Dashboard key={active.id + ':' + portfolioKey} onExpired={expire} />
            : requests ? <InternalRequests key={active.id + ':' + portfolioKey} onExpired={expire} />
            : <PortfolioData key={active.id + ':' + portfolioKey} customerId={detail?.params.id} onExpired={expire} />)}
    </main>
  </div>
}

function PortfolioData({ customerId, onExpired }: { customerId?: string; onExpired: () => void }) {
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [retry, setRetry] = useState(0)
  const target = customerId ? '/customers/' + encodeURIComponent(customerId)
    : '/customers?' + new URLSearchParams({ search: appliedSearch, page: String(page) })
  return <>
    {customerId ? <Link className="back" to="/panel/portfoy">← Müşteri portföyü</Link>
      : <form className="panel-search" onSubmit={event => {
        event.preventDefault()
        setPage(1)
        setAppliedSearch(search.trim())
      }}>
        <label>Müşteri adı<input value={search} onChange={event => setSearch(event.target.value)} maxLength={120} /></label>
        <button>Ara</button>
      </form>}
    <Results key={target + ':' + retry} target={target} detail={!!customerId} searched={!!appliedSearch} page={page}
      setPage={setPage} retry={() => setRetry(value => value + 1)} onExpired={onExpired} />
  </>
}

function Results({ target, detail, searched, page, setPage, retry, onExpired }: {
  target: string; detail: boolean; searched: boolean; page: number; setPage: (page: number) => void; retry: () => void; onExpired: () => void
}) {
  const [data, setData] = useState<Customer | CustomerPage>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    api<Customer | CustomerPage>(target, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setData(value)
    }).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onExpired()
      else setError(errorMessage(error))
    })
    return () => controller.abort()
  }, [target, onExpired])

  const [busy,setBusy] = useState(false)
  const [failure,setFailure] = useState('')
  async function save(path:string, body:object) {
    setBusy(true)
    try {
      await api(path,json('POST',body))
      retry()
    } catch (err) {
      if (err instanceof ApiError && err.status===401) onExpired()
      else setFailure(errorMessage(err))
    } finally { setBusy(false) }
  }
  if (error) return <><ErrorText value={error} /><button onClick={retry}>Tekrar dene</button></>
  if (!data) return <StatusPanel loading>Müşteriler yükleniyor…</StatusPanel>
  if (detail && 'name' in data) return <section className="surface external-card">
    <h2>{data.name}</h2><Badge>{data.archivedAt ? 'Arşivde' : 'Aktif'}</Badge>
  </section>
  if (!('customers' in data)) return null
  const plan = data.subscription
  return <>
    {plan && <section className="surface capacity">
      <strong>{plan.plan ?? 'Plan tanımlı değil'} · Aktif üretici müşteri {plan.used} / {plan.capacity ?? '—'}</strong>
      <form className="actions" onSubmit={event=>{
        event.preventDefault()
        void save('/customers',{name:new FormData(event.currentTarget).get('name')})
      }}>
        <label>Yeni üretici müşteri<input name="name" required maxLength={120}/></label>
        <button disabled={busy}>Müşteri oluştur</button>
      </form>
      <details><summary>Son plan değişiklikleri</summary>
        {plan.history.map(h=><p key={h.created_at}>{new Date(h.created_at).toLocaleString('tr-TR')} · DosyaHat işletmecisi ({h.operator_ref}) · {showPlan(h.details.previous)} → {showPlan(h.details.next)}</p>)}
      </details>
      {failure && <ErrorText value={failure}/>}
    </section>}
    <section className="surface table-wrap">
    {data.customers.length ? <table>
      <thead><tr><th>Müşteri</th><th>Durum</th>{plan && <th>İşlem</th>}</tr></thead>
      <tbody>{data.customers.map(customer => <tr key={customer.id}>
        <td data-label="Müşteri"><Link to={'/panel/musteri/' + customer.id}>{customer.name}</Link></td>
        <td data-label="Durum"><Badge>{customer.archivedAt ? 'Arşivde' : 'Aktif'}</Badge></td>
        {plan && <td data-label="İşlem"><button disabled={busy} onClick={()=>{
          if (customer.archivedAt || window.confirm(customer.name+' arşivlensin mi? Tüm davet ve paylaşım bağlantıları kalıcı olarak kapanacak.'))
            void save('/customers/'+customer.id+(customer.archivedAt?'/activate':'/archive'),{})
        }}>{customer.archivedAt?'Yeniden etkinleştir':'Arşivle'}</button></td>}
      </tr>)}</tbody>
    </table> : <StatusPanel>{searched ? "Aramanıza uygun müşteri bulunamadı." : "Henüz görüntülenecek müşteri yok."}</StatusPanel>}
    {data.total > 25 && <div className="actions panel-pagination">
      <button onClick={() => setPage(page - 1)} disabled={page === 1}>Önceki</button>
      <span>{page} / {Math.ceil(data.total / 25)}</span>
      <button onClick={() => setPage(page + 1)} disabled={page * 25 >= data.total}>Sonraki</button>
    </div>}
  </section></>
}
