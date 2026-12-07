import { useEffect, useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useMatch, useNavigate } from 'react-router-dom'
import { Badge, ErrorText, Heading } from './ui'

type Workspace = { id: string; name: string; role: 'admin' | 'consultant' }
type Session = { activeWorkspace: Workspace | null; workspaces: Workspace[] }
type Customer = { id: string; name: string; archivedAt: string | null }
type CustomerPage = { customers: Customer[]; total: number }

class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}
const errorMessage = (error: unknown) => error instanceof ApiError && error.status < 500
  ? error.message : 'Sunucuya ulaşılamadı. Tekrar deneyin.'
async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch('/api' + path, options)
  if (response.status === 204) return undefined as T
  const data = await response.json()
  if (!response.ok) throw new ApiError(response.status, data.error.message)
  return data as T
}
const json = (method: string, body: object): RequestInit => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

export function Login() {
  const location = useLocation()
  const navigate = useNavigate()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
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
  return <main className="external">
    <Link to="/giris" className="external-brand">DosyaHat</Link>
    <Heading title="Danışmanlık ekibi girişi" />
    <section className="surface external-card">
      {location.state?.expired && <p className="notice" role="status">Oturum bulunamadı veya süresi doldu. Yeniden giriş yapın.</p>}
      <form onSubmit={event => void submit(event)}>
        <label>E-posta<input name="email" type="email" autoComplete="username" required maxLength={254} /></label>
        <label>Parola<input name="password" type="password" autoComplete="current-password" required maxLength={128} /></label>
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
    <aside className="sidebar">
      <Link to="/panel" className="brand"><span aria-hidden="true">D</span> DosyaHat</Link>
      <nav aria-label="Danışmanlık paneli"><Link to="/panel">Müşteri portföyü</Link></nav>
    </aside>
    <main>
      <Heading title={active ? 'Müşteri portföyü' : 'Çalışma alanı'} context={active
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
      {initializing || busy ? <p role="status">Oturum yükleniyor…</p>
        : !session ? <button onClick={() => { setError(''); setInitializing(true); setReload(value => value + 1) }}>Tekrar dene</button>
          : active && <PortfolioData key={active.id + ':' + portfolioKey} customerId={detail?.params.id} onExpired={() => setExpired(true)} />}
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
    {customerId ? <Link className="back" to="/panel">← Müşteri portföyü</Link>
      : <form className="panel-search" onSubmit={event => {
        event.preventDefault()
        setPage(1)
        setAppliedSearch(search.trim())
      }}>
        <label>Müşteri adı<input value={search} onChange={event => setSearch(event.target.value)} maxLength={120} /></label>
        <button>Ara</button>
      </form>}
    <Results key={target + ':' + retry} target={target} detail={!!customerId} page={page}
      setPage={setPage} retry={() => setRetry(value => value + 1)} onExpired={onExpired} />
  </>
}

function Results({ target, detail, page, setPage, retry, onExpired }: {
  target: string; detail: boolean; page: number; setPage: (page: number) => void; retry: () => void; onExpired: () => void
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

  if (error) return <><ErrorText value={error} /><button onClick={retry}>Tekrar dene</button></>
  if (!data) return <p role="status">Müşteriler yükleniyor…</p>
  if (detail && 'name' in data) return <section className="surface external-card">
    <h2>{data.name}</h2><Badge>{data.archivedAt ? 'Arşivde' : 'Aktif'}</Badge>
  </section>
  if (!('customers' in data)) return null
  return <section className="surface table-wrap">
    {data.customers.length ? <table>
      <thead><tr><th>Müşteri</th><th>Durum</th></tr></thead>
      <tbody>{data.customers.map(customer => <tr key={customer.id}>
        <td data-label="Müşteri"><Link to={'/panel/musteri/' + customer.id}>{customer.name}</Link></td>
        <td data-label="Durum"><Badge>{customer.archivedAt ? 'Arşivde' : 'Aktif'}</Badge></td>
      </tr>)}</tbody>
    </table> : <p className="empty">Görüntülenecek müşteri yok.</p>}
    {data.total > 25 && <div className="actions panel-pagination">
      <button onClick={() => setPage(page - 1)} disabled={page === 1}>Önceki</button>
      <span>{page} / {Math.ceil(data.total / 25)}</span>
      <button onClick={() => setPage(page + 1)} disabled={page * 25 >= data.total}>Sonraki</button>
    </div>}
  </section>
}
