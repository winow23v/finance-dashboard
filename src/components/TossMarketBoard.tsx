import { WatchStar } from './watch/WatchStar'
import { useEffect, useState, type ReactNode } from 'react'
import { financialNumber, financialPercent, shareVolume } from '../services/financialNumbers'
import { formatWon } from '../services/formatWon'
import { stockHref } from '../services/marketListings'
import { cachedName, pendingNameLabel, rememberNames, useSymbolNames } from '../services/symbolNames'
import { indexCandlesPath, readTossShared, useTossIndices } from '../services/tossIndicesShared'
import { latestSession } from '../services/indexWindow'
import { indexName, kstStamp, parseTossIntraday, parseTossRanking, rankingPath, rankingViews, sessionLabel, type KrSession, type TossIndex, type TossIntraday, type TossRankRow } from '../services/tossMarket'
import type { MarketIndex } from '../types/finance'

// Rendered by App only for the owner account, so other users never call /api/v1/toss/*.
// Toss current values and KRX confirmed closes are shown separately and never merged into one list.
function usePolled<T>(path: string, parse: (value: unknown) => T, revision: number, everyMs = 30_000) {
  const [state, setState] = useState<{ path: string; data: T | null; failed: boolean }>()
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let loaded = false
    let failures = 0
    const tick = async () => {
      if (!loaded || document.visibilityState === 'visible') {
        try {
          const data = parse(await readTossShared(path, revision))
          loaded = true
          failures = 0
          if (!controller.signal.aborted) setState({ path, data, failed: false })
        } catch {
          failures++
          if (!controller.signal.aborted) setState(previous => ({ path, data: previous?.path === path ? previous.data : null, failed: true }))
        }
      }
      // everyMs 0 = load once (e.g. minute bars while the market is closed).
      // Five failures in a row end the retries; the refresh button (a new revision) starts them again.
      if (!controller.signal.aborted && everyMs > 0 && failures < 5) timer = setTimeout(tick, everyMs)
    }
    void tick()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [path, parse, revision, everyMs])
  return state?.path === path ? state : undefined
}

const movement = (value: number | null) => value === null || value === 0 ? 'krx-flat' : value > 0 ? 'krx-up' : 'krx-down'

const hm = (value: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value))
const yieldFormat = new Intl.NumberFormat('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
// Minute bars of the latest session; the dashed line is the previous close the change is measured against.
function Sparkline({ data, previousClose }: { data: TossIntraday; previousClose: number | null }) {
  const values = data.bars.map(bar => bar.close)
  if (values.length < 2) return <small className="index-spark-empty">장중 분봉 없음</small>
  const all = previousClose === null ? values : [...values, previousClose]
  const low = Math.min(...all), high = Math.max(...all), span = high - low || 1
  const y = (value: number) => 2 + (1 - (value - low) / span) * 36
  const points = values.map((value, index) => `${(index / (values.length - 1) * 120).toFixed(1)},${y(value).toFixed(1)}`).join(' ')
  const last = values.at(-1)!
  const tone = previousClose === null ? 'krx-flat' : movement(last - previousClose)
  return <svg className={'index-spark ' + tone} viewBox="0 0 120 40" preserveAspectRatio="none" role="img"
    aria-label={`${data.tradingDate ?? ''} 장중 분봉 ${values.length}개`}>
    {previousClose !== null && <line x1="0" x2="120" y1={y(previousClose)} y2={y(previousClose)} className="index-spark-base" />}
    <polyline points={points} fill="none" vectorEffect="non-scaling-stroke" />
  </svg>
}

function IndexCard({ index, session, revision, close }: { index: TossIndex; session: KrSession | null; revision: number; close?: MarketIndex }) {
  const live = session?.phase === 'regular' || session?.phase === 'pre' || session?.phase === 'after'
  // Minute bars refresh every 60 s only while a session is open; otherwise the last session is loaded once.
  const intraday = usePolled(indexCandlesPath(index.symbol, true), parseTossIntraday, revision, live ? 60_000 : 0)
  return <div className="toss-index-card">
    <dt>{indexName[index.symbol]}</dt>
    <dd>
      <strong>{financialNumber(index.value)}</strong>
      {index.change === null ? <span className="krx-flat"> 전일 대비 미제공</span>
        : <span className={movement(index.change)}> {financialNumber(index.change, 2, true)} ({financialPercent(index.changePercent, true)})</span>}
      <small>{live ? '토스 장중 현재가' : '토스 최근 값'} · {kstStamp(index.observedAt)}</small>
      {/* Toss gave no change: the KRX close is listed on its own line with its date, never merged into the Toss value. */}
      {index.change === null && close && close.status !== 'unavailable' && close.changePercent !== null && close.tradingDate === index.tradingDate
        && <small>KRX 확정 {close.tradingDate} 종가 {financialNumber(close.price)} <span className={movement(close.changePercent)}>{financialPercent(close.changePercent, true)}</span></small>}
      {index.previousClose !== null && <small>기준: {index.previousTradingDate} 종가 {financialNumber(index.previousClose)} (토스 일봉)</small>}
      {intraday?.data ? <Sparkline data={{ ...intraday.data, bars: latestSession(intraday.data.bars).bars }} previousClose={index.previousClose} />
        : intraday && <small className="index-spark-empty">장중 차트 사용 불가</small>}
    </dd>
  </div>
}

function Indices({ revision, closes }: { revision: number; closes: MarketIndex[] }) {
  const result = useTossIndices(true, revision)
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
  const { indices, session } = result.data
  const main = indices.filter(index => index.unit === 'point')
  const bonds = indices.filter(index => index.unit === 'percent')
  return <>
    <p className="market-session" role="status">
      <span className={'session-chip session-' + (session?.phase ?? 'unknown')}>{sessionLabel[session?.phase ?? 'unknown']}</span>
      {session?.regularStart && session.regularEnd && <small>정규장 {hm(session.regularStart)}–{hm(session.regularEnd)} KST (KRX+NXT 통합)</small>}
      {result.failed && <small> · 갱신에 실패해 이전 값을 표시합니다.</small>}
    </p>
    <dl className="toss-index-grid">{main.map(index => <IndexCard key={index.symbol} index={index} session={session} revision={revision} close={closes.find(quote => quote.id === index.symbol.toLowerCase())} />)}</dl>
    {!!bonds.length && <dl className="bond-strip" aria-label="국고채 금리">{bonds.map(bond => <div key={bond.symbol}>
      <dt>{indexName[bond.symbol]}</dt>
      <dd><strong>{bond.value === null ? '—' : yieldFormat.format(bond.value)}%</strong>
        {bond.change !== null && <span className={movement(bond.change)}> {financialNumber(bond.change * 100, 1, true)}bp</span>}</dd></div>)}</dl>}
  </>
}

function Row({ row, view }: { row: TossRankRow; view: typeof rankingViews[number]['key'] }) {
  const listing = { market: 'KR', exchange: 'XKRX', symbol: row.symbol } as const
  return <li className="has-watch">
    <WatchStar item={listing} name={row.name ?? row.symbol} />
    <a className="stock-detail-link" href={stockHref(listing)}>
      {/* Toss's own name first, then a name learned from KRX/DART; a bare code is never shown alone. */}
      <span className="mover-name">{row.rank}. {row.name ?? cachedName({ market: 'KR', symbol: row.symbol }) ?? pendingNameLabel(row.symbol)}</span>
      <small>{[row.listedMarket, row.symbol].filter(Boolean).join(' · ')}</small>
    </a>
    <span className="toss-rank-value">
      <span>{row.price === null ? '가격 미제공' : financialNumber(row.price, 0) + '원'} <span className={movement(row.changePercent)}>{row.changePercent === null ? '' : financialPercent(row.changePercent, true)}</span></span>
      {view === 'turnover' && <small>거래대금 {formatWon(row.tradingAmount)}</small>}
      {view === 'volume' && <small>거래량 {shareVolume(row.tradingVolume)}</small>}
    </span>
  </li>
}

/** KOSPI/KOSDAQ (Toss intraday) and government bond yields: shown above the domestic market tabs. */
export function TossIndexBoard({ revision, closes }: { revision: number; closes: MarketIndex[] }) {
  return <section className="panel toss-market" aria-label="토스 시장 현황">
    <div className="section-heading"><h2>시장 현황 <small>토스증권</small></h2></div>
    <Indices revision={revision} closes={closes} />
  </section>
}

/** Toss top-20 ranking (상승률 · 하락률 · 거래대금 · 거래량) for the 실시간 순위 tab. `fallback` renders when Toss fails. */
export function TossRankings({ revision, fallback }: { revision: number; fallback?: ReactNode }) {
  const [key, setKey] = useState<typeof rankingViews[number]['key']>('gainers')
  const view = rankingViews.find(item => item.key === key)!
  const session = useTossIndices(true, revision)?.data?.session
  const closed = session?.phase === 'closed' || session?.phase === 'holiday'
  const result = usePolled(rankingPath(view, 20), parseTossRanking, revision, closed ? 0 : 30_000)
  useSymbolNames()
  const rows = result?.data?.rankings
  useEffect(() => { if (rows) rememberNames(rows.map(row => [{ market: 'KR', symbol: row.symbol }, row.name] as const)) }, [rows])
  if (result && !result.data && fallback) return <>
    <p className="heatmap-meta" role="status">토스 순위를 사용할 수 없어 KRX 확정 종가 기준 순위를 표시합니다.</p>
    {fallback}
  </>
  return <section className="panel toss-market" aria-label="실시간 순위">
    <div className="section-heading"><h2>실시간 순위 <small>토스증권 20위</small></h2></div>
    <div className="periods" role="group" aria-label="순위 기준">
      {rankingViews.map(item => <button key={item.key} type="button" aria-pressed={key === item.key} onClick={() => setKey(item.key)}>{item.label}</button>)}
    </div>
    {!result ? <p className="state" role="status">순위를 불러오는 중입니다.</p>
      : !result.data ? <p className="state" role="status">토스 순위를 사용할 수 없습니다.</p>
        : <>
          <p className="heatmap-meta">{closed && `${session.phase === 'holiday' ? '휴장' : '장 마감'} · 마지막 집계 · `}{view.basis} · 토스 집계 {kstStamp(result.data.rankedAt)}{result.failed ? ' · 갱신 실패, 이전 값' : ''}</p>
          {result.data.rankings.length ? <ol className="stock-list ranking-list">{result.data.rankings.map(row => <Row key={row.symbol} row={row} view={key} />)}</ol>
            : <p className="state" role="status">집계된 순위가 없습니다.</p>}
        </>}
  </section>
}
