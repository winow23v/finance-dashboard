import { useEffect, useMemo, useState } from 'react'
import { GitCompareArrows } from 'lucide-react'
import { PriceChart } from './charts/PriceChart'
import { StockPicker, type PickedStock } from './StockPicker'
import { readKrxStockHistory, readUsStockHistory } from '../services/stockHistoryCache'
import { formatFundamentalValue, fundamentalsErrorMessage, fundamentalReason, getStockFundamentals, type FundamentalAccess, type FundamentalMetric } from '../services/fundamentals'
import { formatWon } from '../services/formatWon'
import { financialPercent } from '../services/financialNumbers'
import type { DailyOhlcvBar } from '../types/marketDataProvider'

const periods = { '1M': 21, '3M': 63, '6M': 126, '1Y': 252 } as const
type Period = keyof typeof periods
type Side = { bars: readonly DailyOhlcvBar[]; metrics: FundamentalMetric[] | null; error?: string; metricsNote?: string }
const colors = ['var(--accent)', 'var(--favorite)'] as const

async function loadSide(stock: PickedStock, access: FundamentalAccess): Promise<Side> {
  const history = stock.market === 'KR' ? await readKrxStockHistory(stock.symbol) : await readUsStockHistory(stock.symbol)
  const bars = 'status' in history && history.status === 'unavailable' ? [] : history.history?.bars ?? []
  // OPEN DART ratios exist for KR issuers only, and the API serves them to the admin account only (as on the stock page).
  if (stock.market !== 'KR') return { bars, metrics: null, metricsNote: '미국 종목 재무비율은 아직 제공하지 않습니다.' }
  // Other accounts get no ratio rows at all (and no fundamentals request); see the table below.
  if (access !== 'admin') return { bars, metrics: null }
  return getStockFundamentals(stock.symbol, AbortSignal.timeout(15_000)).then(
    data => ({ bars, metrics: data.metrics, metricsNote: data.mappingReason === 'financial-snapshot-unavailable'
      ? `${stock.name}: OPEN DART 재무제표가 아직 수집되지 않았습니다. 이번 조회로 수집 대기열에 등록되며, 수집 뒤 다시 표시됩니다.` : undefined }),
    error => ({ bars, metrics: null, metricsNote: fundamentalsErrorMessage(error) }))
}

function useSide(stock: PickedStock | null, access: FundamentalAccess) {
  const key = stock ? stock.market + ':' + stock.symbol : ''
  const [state, setState] = useState<{ key: string; side: Side }>()
  useEffect(() => {
    if (!stock) return
    let active = true
    loadSide(stock, access).then(side => { if (active) setState({ key, side }) },
      () => { if (active) setState({ key, side: { bars: [], metrics: null, error: '시세를 불러오지 못했습니다.' } }) })
    return () => { active = false }
  }, [key, stock, access])
  return stock && state?.key === key ? state.side : undefined
}

/** A vs B: returns rebased to 0% on the first common trading day, plus PER/PBR/ROE/market cap side by side. */
export function Compare({ live, access = 'guest' }: { live: boolean; access?: FundamentalAccess }) {
  const [a, setA] = useState<PickedStock | null>({ market: 'KR', exchange: 'XKRX', symbol: '005930', name: '삼성전자', currency: 'KRW' })
  const [b, setB] = useState<PickedStock | null>({ market: 'KR', exchange: 'XKRX', symbol: '000660', name: 'SK하이닉스', currency: 'KRW' })
  const [period, setPeriod] = useState<Period>('3M')
  const left = useSide(live ? a : null, access), right = useSide(live ? b : null, access)

  const lines = useMemo(() => {
    if (!a || !b || !left?.bars.length || !right?.bars.length) return []
    // Only dates both series traded; each line starts at 0% on the first shared date.
    const rightDates = new Set(right.bars.map(bar => bar.tradingDate))
    const common = left.bars.map(bar => bar.tradingDate).filter(date => rightDates.has(date)).slice(-periods[period])
    if (common.length < 2) return []
    const shared = new Set(common)
    return [[a, left], [b, right]].map(([stock, side], index) => {
      const bars = (side as Side).bars.filter(bar => shared.has(bar.tradingDate))
      const base = bars[0].close
      return { id: 'line' + index, label: (stock as PickedStock).name, color: colors[index], points: bars.map(bar => ({ time: bar.tradingDate, value: (bar.close / base - 1) * 100 })) }
    })
  }, [a, b, left, right, period])
  const formatPercent = useMemo(() => (value: number) => financialPercent(value, true), [])

  if (!live) return <section className="panel compare"><p className="state" role="status">종목 비교는 실제 시세가 연결된 화면에서 사용할 수 있습니다.</p></section>
  const metric = (side: Side | undefined, id: string) => {
    if (!side) return '—'
    const found = side.metrics?.find(item => item.id === id)
    if (!found) return '미제공'
    const reason = found.value === null ? fundamentalReason(found) : undefined
    return <>{formatFundamentalValue(found).replace('N/A', '계산 불가')}{reason && <small className="compare-reason">{reason}</small>}</>
  }
  const marketCap = (side: Side | undefined, stock: PickedStock | null) => {
    const bar = side?.bars.at(-1)
    if (bar?.marketCap == null) return <>미제공{stock?.market === 'US' && <small className="compare-reason">미국 종목 시가총액은 수집하지 않습니다</small>}</>
    return <>{formatWon(bar.marketCap)}<small className="compare-reason">KRX {bar.tradingDate} 종가 · 이 종목 기준</small></>
  }
  const basis = (side: Side | undefined) => {
    const metric = side?.metrics?.find(item => item.fiscalEnd && item.receipt)
    return metric ? `${metric.fiscalEnd} 결산 (공시 ${metric.receipt!.filedAt}, ${metric.scope === 'CFS' ? '연결' : '별도'})` : null
  }
  const change = (line: typeof lines[number] | undefined) => line ? financialPercent(line.points.at(-1)!.value, true) : '—'

  return <section className="panel compare" aria-labelledby="compare-title">
    <header className="panel-heading"><h2 id="compare-title"><GitCompareArrows size={17} strokeWidth={1.75} aria-hidden="true" /> 두 종목 비교</h2></header>
    <div className="compare-pickers">
      <div className="compare-pick" data-slot="a"><span className="compare-swatch" aria-hidden="true" />A <StockPicker value={a} onPick={setA} live={live} /></div>
      <div className="compare-pick" data-slot="b"><span className="compare-swatch" aria-hidden="true" />B <StockPicker value={b} onPick={setB} live={live} /></div>
    </div>
    <div className="segmented" role="group" aria-label="비교 기간">
      {(Object.keys(periods) as Period[]).map(key => <button key={key} type="button" aria-pressed={period === key} onClick={() => setPeriod(key)}>{key}</button>)}
    </div>
    {!left || !right ? <div className="chart-skeleton compare-chart-skeleton" role="status" aria-label="두 종목의 일봉을 불러오는 중입니다"><i /><i /><i /><i /><i /><i /><i /><i /></div>
      : left.error || right.error ? <p className="state" role="alert">{left.error ?? right.error}</p>
      : !lines.length ? <p className="state" role="status">두 종목이 함께 거래된 일봉이 부족해 비교할 수 없습니다.</p>
      : <PriceChart label="정규화 수익률 비교 (첫 공통 거래일 = 0%)" mode="line" height={320} lines={lines} formatPrice={formatPercent} />}
    <p className="compare-note">각 종목의 첫 공통 거래일 종가를 0%로 둔 단순 가격 수익률입니다(배당 미포함, 통화 환산 없음).</p>
    <table className="compare-table">
      <thead><tr><th scope="col">항목</th><th scope="col">A · {a?.name ?? '—'}</th><th scope="col">B · {b?.name ?? '—'}</th></tr></thead>
      <tbody>
        <tr><th scope="row">{period} 수익률</th><td>{change(lines[0])}</td><td>{change(lines[1])}</td></tr>
        {access === 'admin' && (['per', 'pbr', 'roe'] as const).map(id => <tr key={id}><th scope="row">{id.toUpperCase()}</th><td>{metric(left, id)}</td><td>{metric(right, id)}</td></tr>)}
        <tr><th scope="row">시가총액</th><td>{marketCap(left, a)}</td><td>{marketCap(right, b)}</td></tr>
        {(basis(left) || basis(right)) && <tr><th scope="row">재무 기준</th><td><small>{basis(left) ?? '—'}</small></td><td><small>{basis(right) ?? '—'}</small></td></tr>}
      </tbody>
    </table>
    {[...new Set([left?.metricsNote, right?.metricsNote].filter(Boolean))].map(note => <p key={note} className="compare-note" role="note">{note}</p>)}
  </section>
}
