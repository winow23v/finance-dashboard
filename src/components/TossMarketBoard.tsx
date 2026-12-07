import { useEffect, useState } from 'react'
import { getJson } from '../services/apiFinanceService'
import { financialNumber, financialPercent, shareVolume } from '../services/financialNumbers'
import { formatWon } from '../services/formatWon'
import { stockHref } from '../services/marketListings'
import { kstStamp, parseTossIndices, parseTossRanking, rankingPath, rankingViews, type TossRankRow } from '../services/tossMarket'
import type { MarketIndex } from '../types/finance'

// Owner-only. Rendered by App only for the owner account, so other users never call /api/v1/toss/*.
// Toss current values and KRX confirmed closes are shown separately and never merged into one list.
function usePolled<T>(path: string, parse: (value: unknown) => T, revision: number) {
  const [state, setState] = useState<{ path: string; data: T | null; failed: boolean }>()
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let loaded = false
    const tick = async () => {
      if (!loaded || document.visibilityState === 'visible') {
        try {
          const data = parse(await getJson(path, false, controller.signal, 20_000))
          loaded = true
          if (!controller.signal.aborted) setState({ path, data, failed: false })
        } catch {
          if (!controller.signal.aborted) setState(previous => ({ path, data: previous?.path === path ? previous.data : null, failed: true }))
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(tick, 30_000)
    }
    void tick()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [path, parse, revision])
  return state?.path === path ? state : undefined
}

const movement = (value: number | null) => value === null || value === 0 ? 'krx-flat' : value > 0 ? 'krx-up' : 'krx-down'

function Indices({ revision, closes }: { revision: number; closes: MarketIndex[] }) {
  const result = usePolled('/api/v1/toss/kr/indicators', parseTossIndices, revision)
  if (!result) return <p className="state" role="status">토스 지수를 불러오는 중입니다.</p>
  if (!result.data) {
    const confirmed = closes.flatMap(quote => quote.market === 'KR' && quote.status !== 'unavailable' ? [quote] : [])
    return <>
      <p className="heatmap-meta" role="status">토스 지수를 사용할 수 없습니다.{confirmed.length ? ' KRX 확정 종가를 표시합니다.' : ''}</p>
      {!!confirmed.length && <dl className="toss-index-grid">{confirmed.map(quote => <div key={quote.id}>
        <dt>{quote.name}</dt><dd><strong>{financialNumber(quote.price)}</strong>
          {quote.changePercent !== null && <span className={movement(quote.changePercent)}> {financialPercent(quote.changePercent, true)}</span>}
          <small>{quote.tradingDate} 종가 · {quote.source}</small></dd></div>)}</dl>}
    </>
  }
  return <>
    {result.failed && <p className="heatmap-meta" role="status">갱신에 실패해 이전 값을 표시합니다.</p>}
    <dl className="toss-index-grid">{result.data.map(index => <div key={index.symbol}>
      <dt>{index.symbol}</dt><dd><strong>{financialNumber(index.value)}</strong><small>토스 현재가 · {kstStamp(index.observedAt)}</small></dd></div>)}</dl>
  </>
}

function Row({ row, view }: { row: TossRankRow; view: typeof rankingViews[number]['key'] }) {
  return <li>
    <a className="stock-detail-link" href={stockHref({ market: 'KR', exchange: 'XKRX', symbol: row.symbol })}>
      <span className="mover-name">{row.rank}. {row.name ?? row.symbol}</span>
      <small>{[row.listedMarket, row.name ? row.symbol : '종목명 미확인'].filter(Boolean).join(' · ')}</small>
    </a>
    <span className="toss-rank-value">
      <span>{row.price === null ? '가격 미제공' : financialNumber(row.price, 0) + '원'} <span className={movement(row.changePercent)}>{row.changePercent === null ? '' : financialPercent(row.changePercent, true)}</span></span>
      {view === 'turnover' && <small>거래대금 {formatWon(row.tradingAmount)}</small>}
      {view === 'volume' && <small>거래량 {shareVolume(row.tradingVolume)}</small>}
    </span>
  </li>
}

export function TossMarketBoard({ revision, closes, summary }: { revision: number; closes: MarketIndex[]; summary?: boolean }) {
  const [key, setKey] = useState<typeof rankingViews[number]['key']>('gainers')
  const view = rankingViews.find(item => item.key === key)!
  const result = usePolled(rankingPath(view, summary ? 5 : 20), parseTossRanking, revision)
  return <section className="panel toss-market" aria-label="토스 시장 현황">
    <div className="section-heading"><h2>시장 현황 <small>토스증권 · 소유자 전용</small></h2></div>
    <Indices revision={revision} closes={closes} />
    <div className="periods" role="group" aria-label="토스 순위 기준">
      {rankingViews.map(item => <button key={item.key} type="button" aria-pressed={key === item.key} onClick={() => setKey(item.key)}>{item.label}</button>)}
    </div>
    {!result ? <p className="state" role="status">순위를 불러오는 중입니다.</p>
      : !result.data ? <p className="state" role="status">토스 순위를 사용할 수 없습니다. 아래 KRX 확정 종가 순위를 확인하세요.</p>
        : <>
          <p className="heatmap-meta">{view.basis} · 토스 집계 {kstStamp(result.data.rankedAt)}{result.failed ? ' · 갱신 실패, 이전 값' : ''}</p>
          {result.data.rankings.length ? <ol className="stock-list ranking-list">{result.data.rankings.map(row => <Row key={row.symbol} row={row} view={key} />)}</ol>
            : <p className="state" role="status">집계된 순위가 없습니다.</p>}
        </>}
  </section>
}
