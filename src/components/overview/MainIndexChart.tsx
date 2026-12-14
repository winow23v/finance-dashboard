import { track } from '../../services/analytics'
import { ArrowUpRight } from 'lucide-react'
import { useMemo, useState } from 'react'
import { PriceChart } from '../charts/PriceChart'
import { LoadingSkeleton } from '../LoadingSkeleton'
import { useTossIndices } from '../../services/tossIndicesShared'
import { dayBase } from '../../services/indexWindow'
import { dailyChange } from '../../services/chartMath'
import { supportsPeriod, useIndexSeries, type IndexId } from '../../services/indexSeries'
import { financialNumber, financialPercent } from '../../services/financialNumbers'
import type { Period } from '../../types/finance'
import { href } from '../../services/routes'

const names: Record<IndexId, string> = { kospi: 'KOSPI', kosdaq: 'KOSDAQ', spx: 'S&P 500', nasdaq: 'NASDAQ', dow: 'Dow Jones' }
const periods: Period[] = ['1D', '1W', '1M', '3M', '1Y']
const clock = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** One selectable index on an interactive TradingView chart: the overview's main visual. */
export function MainIndexChart({ indices, mode, revision, selected, onSelect }: {
  indices: IndexId[]; mode: 'api' | 'demo'; revision: number; selected: IndexId; onSelect: (id: IndexId) => void
}) {
  const id = indices.includes(selected) ? selected : indices[0]
  const [chosen, setPeriod] = useState<Period>('3M')
  const period = supportsPeriod(id, chosen, mode === 'demo') ? chosen : '3M'
  const series = useIndexSeries(id, period, mode, revision)
  const bars = series.status === 'ready' ? series.bars : undefined
  const oneDay = period === '1D'
  // The strip and summary measure from the official previous close of these indicators; the 1D chart uses the same one.
  const official = useTossIndices(oneDay && mode === 'api' && (id === 'kospi' || id === 'kosdaq'), revision)?.data?.indices.find(row => row.symbol === id.toUpperCase())
  const base = oneDay && series.status === 'ready' && series.intraday && bars
    ? dayBase({ date: series.sessionDate ?? null, previousClose: series.previousClose ?? null, bars }, official) : null
  const previousClose = oneDay ? base?.fromPreviousClose ? base.value : undefined : bars?.at(-2)?.close
  const last = bars?.at(-1)?.close
  // Two different figures: the day's change from the previous close, and the return over the chosen period.
  const daily = series.status === 'ready' && (oneDay || !series.intraday) ? dailyChange(last, previousClose) : null
  const periodReturn = !oneDay && series.status === 'ready' ? dailyChange(last, bars?.[0]?.close) : null
  const direction = !daily ? 'flat' : daily.amount > 0 ? 'up' : daily.amount < 0 ? 'down' : 'flat'
  const first = oneDay ? previousClose : bars?.[0]?.close
  const chart = useMemo(() => bars && bars.length > 1
    ? <PriceChart bars={bars} intraday={series.status === 'ready' && series.intraday} baseline={first} height={320}
      label={`${names[id]} ${period} 추이 차트`} />
    : null, [bars, first, id, period, series])

  return <section id="overview-index-chart" tabIndex={-1} className="panel cockpit-chart" aria-labelledby="main-chart-title">
    <header className="cockpit-chart-head">
      <div className="segmented" role="tablist" aria-label="지수 선택">
        {indices.map(item => <button key={item} type="button" role="tab" aria-selected={item === id} onClick={() => onSelect(item)}>{names[item]}</button>)}
      </div>
      <a className="text-link" href={href('index/' + id)}>상세<ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" /></a>
    </header>
    <div className="cockpit-chart-quote">
      <h2 id="main-chart-title" className="sr-only">{names[id]} 차트</h2>
      <strong className="hero-price num">{last !== undefined ? financialNumber(last) : '—'}</strong>
      {series.status === 'ready' && (daily ? <span className={'hero-change num ' + direction}>{financialNumber(daily.amount, 2, true)} ({financialPercent(daily.percent, true)})</span>
        : <span className="hero-change flat">전일 종가 없음</span>)}
      <small className="num">{series.status === 'ready' ? '당일 (전일 종가 대비)' : ''}</small>
      {periodReturn && <span className="hero-period num">{period} 기간 수익률 <b className={periodReturn.amount > 0 ? 'up' : periodReturn.amount < 0 ? 'down' : 'flat'}>{financialPercent(periodReturn.percent, true)}</b></span>}
    </div>
    {series.status === 'loading' ? <LoadingSkeleton message="지수 차트를 불러오는 중입니다." shape="chart" />
      : series.status === 'error' ? <p className="state" role="status">{series.message}</p>
        : chart ?? <p className="state" role="status">표시할 봉이 없습니다.</p>}
    <footer className="cockpit-chart-foot">
      <div className="segmented segmented-sm" role="group" aria-label="기간">
        {periods.map(item => {
          const available = supportsPeriod(id, item, mode === 'demo')
          return <button key={item} type="button" aria-pressed={item === period} disabled={!available}
            title={available ? undefined : '미국 지수는 일봉만 제공합니다'} onClick={() => { setPeriod(item); track('chart_interaction', { feature_name: 'index_chart', chart_period: item }) }}>{item}</button>
        })}
      </div>
      {series.status === 'ready' && <small className="index-basis">{(() => {
        // Basis of the latest bar, shown directly: intraday minute bars carry a time, daily bars are closes.
        const last = series.bars.at(-1)?.time
        // Today's Toss daily bar is still moving during the session, so it is not called a close.
        const today = !series.intraday && (id === 'kospi' || id === 'kosdaq') && last === new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
        return last && <><time dateTime={last}>{series.intraday ? clock.format(new Date(last)) + ' KST' : last}</time>{series.intraday ? ' 분봉 기준' : today ? ' 일봉 · 장중에는 현재값' : ' 종가 기준'} · </>
      })()}{series.source}{series.simulated ? ' · 실제 시세 아님' : ''}</small>}
    </footer>
  </section>
}
