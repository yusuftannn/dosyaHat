import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { REQUEST_METRICS, type RequestMetric } from '../shared/request-metrics.js'
import { Badge, date, ErrorText, StatusPanel } from './ui'
import { useResult } from './use-result'
import type { RequestRow } from './request-status'

export const metricLabels: Record<RequestMetric, string> = {
  overdue: 'Geciken talepler',
  review: 'İnceleme bekleyen talepler',
  delivery: 'Teslimata hazır talepler',
}
const metricHelp: Record<RequestMetric, string> = {
  overdue: 'Son tarihi geçmiş açık talepler.',
  review: 'En az bir güncel belge sürümü inceleme bekliyor.',
  delivery: 'Kabul edilen güncel belgelerden en az biri henüz yayımlanmadı. Kısmi paylaşımda talep burada kalır.',
}
type Choice = { id: string; name: string }
type Options = { customers: Choice[]; periods: Choice[] }
type DashboardData = Options & { counts: Record<RequestMetric, number>; work: RequestRow[] }

export function Dashboard({ onExpired }: { onExpired: () => void }) {
  const [search, setSearch] = useSearchParams()
  const [retry, setRetry] = useState(0)
  const [options, setOptions] = useState<Options>()
  const filters = new URLSearchParams()
  for (const name of ['customer', 'period']) {
    const value = search.get(name)
    if (value) filters.set(name, value)
  }
  const result = useResult<DashboardData>('/dashboard?' + filters, onExpired, retry)
  const data = result?.value
  useEffect(() => {
    if (data) setOptions({ customers: data.customers, periods: data.periods })
  }, [data])

  function change(name: string, value: string) {
    if (value) filters.set(name, value)
    else filters.delete(name)
    setSearch(filters)
  }

  return <div className="operations-dashboard">
    <section aria-label="Operasyon filtreleri" className="surface dashboard-filters">
      <label htmlFor="dashboard-customer">Müşteri</label>
      <select id="dashboard-customer" value={filters.get('customer') ?? ''} onChange={event=>change('customer',event.target.value)}>
        <option value="">Tüm müşteriler</option>
        {filters.has('customer')&&!options?.customers.some(item=>item.id===filters.get('customer'))&&
          <option value={filters.get('customer')!}>Seçili müşteri</option>}
        {options?.customers.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <label htmlFor="dashboard-period">Dönem</label>
      <select id="dashboard-period" value={filters.get('period') ?? ''} onChange={event=>change('period',event.target.value)}>
        <option value="">Tüm dönemler</option>
        {filters.has('period')&&!options?.periods.some(item=>item.id===filters.get('period'))&&
          <option value={filters.get('period')!}>Seçili dönem</option>}
        {options?.periods.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      {filters.size>0 && <button className="text-button" type="button" onClick={()=>setSearch({})}>Filtreleri temizle</button>}
    </section>
    {result?.error ? <section className="surface external-card">
      <ErrorText value={result.error}/><button onClick={()=>setRetry(value=>value+1)}>Tekrar dene</button>
    </section> : !data ? <section className="surface"><StatusPanel loading>Operasyon verileri yükleniyor…</StatusPanel></section>
      : <>
        <div className="metric-grid">
          {REQUEST_METRICS.map(metric=>{
            const destination = new URLSearchParams(filters)
            destination.set('metric',metric)
            return <Link key={metric} className="surface metric-card" to={'/panel/talepler?'+destination}>
              <h2>{metricLabels[metric]}</h2>
              <div className="metric-count"><strong className="numeric">{data.counts[metric]}</strong><span aria-hidden="true">→</span></div>
              <p className="muted">{metricHelp[metric]}</p>
            </Link>
          })}
        </div>
        <section className="surface external-card">
          <h2>Öncelikli işler</h2>
          {data.work.length ? <ul className="internal-items dashboard-work">{data.work.map(row=><li key={row.id}>
            <div className="work-identity">
              <Link to={'/panel/talepler/'+row.id}>{row.facility} · {row.period} dönemi</Link>
              <small>{row.customer} · Son tarih <time dateTime={row.dueDate}>{date(row.dueDate)}</time></small>
            </div>
            <div className="badges">{row.overdue&&<Badge>Gecikti</Badge>}
              {row.pendingReview&&<Badge>İnceleme bekliyor</Badge>}</div>
          </li>)}</ul> : <StatusPanel>{filters.size ? 'Seçili filtrelere uyan öncelikli iş yok.' : 'Geciken veya inceleme bekleyen talep yok.'}</StatusPanel>}
        </section>
      </>}
  </div>
}
