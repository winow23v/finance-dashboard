import { ArrowUpRight, ArrowLeftRight } from 'lucide-react'
import { latestRate, useFxLatest, type Currency } from '../../services/fxRates'
import { financialRate } from '../../services/financialNumbers'
import { href } from '../../services/routes'

const pairs: readonly [Currency, string, number][] = [['USD', '달러 USD', 1], ['JPY', '엔 100 JPY', 100], ['EUR', '유로 EUR', 1]]

/** Three reference rates from the response the header already loads; schedules and series stay on the economy page. */
export function EconomySummary({ revision, live }: { revision: number; live: boolean }) {
  const latest = useFxLatest(revision, live)
  const rows = pairs.map(([base, label, unit]) => ({ base, label, unit, value: latestRate(latest?.data, base, 'KRW') }))
  const date = rows.find(row => row.value?.observationDate)?.value?.observationDate
  return <section className="panel economy-summary" aria-labelledby="economy-summary-title">
    <header className="side-card-head">
      <h2 id="economy-summary-title"><ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" />경제·환율</h2>
      <a className="text-link" href={href('economy')}>더 보기<ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" /></a>
    </header>
    {!live ? <p className="side-empty">실제 환율이 연결된 환경에서 제공합니다.</p>
      : !latest ? <p className="side-empty" role="status">환율을 불러오는 중입니다.</p>
        : !date ? <p className="side-empty" role="status">확인된 환율이 없습니다.</p>
          : <>
            <dl className="economy-rates">{rows.map(row => <div key={row.base}><dt>{row.label}</dt>
              <dd className="num">{row.value?.rate == null ? '—' : financialRate(row.value.rate * row.unit, 'KRW') + '원'}</dd></div>)}</dl>
            <p className="heatmap-meta">{date} ECB 기준환율{latest.refreshFailed || latest.data?.refreshError ? ' · 갱신 지연' : ''}</p>
          </>}
  </section>
}
