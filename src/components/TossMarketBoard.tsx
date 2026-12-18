import { DisplayCurrencyToggle, DisplayPrice } from './DisplayCurrency'
import { QuoteStatus } from './ui/QuoteStatus'
import { ProgressiveList } from './ui/ProgressiveList'
import { WatchStar } from './watch/WatchStar'
import { useEffect, useState, type ReactNode } from 'react'
import { financialNumber, financialPercent, shareVolume } from '../services/financialNumbers'
import { formatWon } from '../services/formatWon'
import { stockHref } from '../services/marketListings'
import { cachedName, pendingNameLabel, rememberNames, useSymbolNames } from '../services/symbolNames'
import { readTossShared, useTossIndices } from '../services/tossIndicesShared'
import { onMemberDataReset } from '../services/requestCache'
import { indexName, parseTossRanking, rankingPath, rankingViews, sessionLabel, type TossRankRow } from '../services/tossMarket'

// Rendered by App only for the owner account, so other users never call /api/v1/toss/*.
// Toss current values and KRX confirmed closes are shown separately and never merged into one list.
// The last good answer of each path, so coming back to the screen shows it while the next one is read.
// Dropped with the other member caches on sign-out or account switch.
const lastGood = new Map<string, unknown>()
onMemberDataReset(() => lastGood.clear())

function usePolled<T>(path: string, parse: (value: unknown) => T, revision: number, everyMs = 30_000) {
  const [state, setState] = useState<{ path: string; data: T | null; failed: boolean; kept?: boolean }>()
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
          if (!controller.signal.aborted) { lastGood.set(path, data); setState({ path, data, failed: false }) }
        } catch {
          failures++
          if (!controller.signal.aborted) setState(previous => ({ path, data: previous?.path === path ? previous.data : (lastGood.get(path) as T | undefined) ?? null, failed: true }))
        }
      }
      // everyMs 0 = load once (e.g. minute bars while the market is closed).
      // Five failures in a row end the retries; the refresh button (a new revision) starts them again.
      if (!controller.signal.aborted && everyMs > 0 && failures < 5) timer = setTimeout(tick, everyMs)
    }
    void tick()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [path, parse, revision, everyMs])
  if (state?.path === path) return state
  const kept = lastGood.get(path) as T | undefined
  return kept === undefined ? undefined : { path, data: kept, failed: false, kept: true }
}

const movement = (value: number | null) => value === null || value === 0 ? 'krx-flat' : value > 0 ? 'krx-up' : 'krx-down'

const hm = (value: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value))
const yieldFormat = new Intl.NumberFormat('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
function Status({ revision }: { revision: number }) {
  const result = useTossIndices(true, revision)
  if (!result) return <p className="state" role="status">장 상태를 불러오는 중입니다.</p>
  if (!result.data) return <p className="heatmap-meta" role="status">토스 장 상태·국고채 금리를 사용할 수 없습니다.</p>
  const { indices, session } = result.data
  const bonds = indices.filter(index => index.unit === 'percent')
  return <>
    <p className="market-session" role="status">
      <span className={'session-chip session-' + (session?.phase ?? 'unknown')}>{sessionLabel[session?.phase ?? 'unknown']}</span>
      {session?.regularStart && session.regularEnd && <small>정규장 {hm(session.regularStart)}–{hm(session.regularEnd)} KST (KRX+NXT 통합)</small>}
      {result.failed && <small> · 갱신에 실패해 이전 값을 표시합니다.</small>}
    </p>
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
      <span><DisplayPrice value={row.price} currency="KRW" fallback="가격 미제공" /></span><span className={movement(row.changePercent)}>{row.changePercent === null ? '' : financialPercent(row.changePercent, true)}</span>
      {view === 'turnover' && <small>거래대금 {formatWon(row.tradingAmount)}</small>}
      {view === 'volume' && <small>거래량 {shareVolume(row.tradingVolume)}</small>}
    </span>
  </li>
}

/** Session phase and government bond yields. The indices themselves are in the top strip and on their detail pages. */
export function TossMarketStatus({ revision }: { revision: number }) {
  return <section className="panel toss-market" aria-label="장 상태와 금리">
    <div className="section-heading"><h2>장 상태 · 국고채 금리 <small>토스증권</small></h2></div>
    <Status revision={revision} />
  </section>
}

/** Toss top-20 ranking (상승률 · 하락률 · 거래대금 · 거래량) for the 실시간 순위 tab. `fallback` renders when Toss fails. */
export function TossRankings({ revision, fallback }: { revision: number; fallback?: ReactNode }) {
  const [key, setKey] = useState<typeof rankingViews[number]['key']>('turnover')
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
  return <section className="panel toss-market" aria-label="종목 순위">
    <div className="section-heading ui-list-heading"><h2>종목 순위 <small>토스증권 20위</small></h2><DisplayCurrencyToggle /></div>
    <div className="periods" role="group" aria-label="순위 기준">
      {rankingViews.map(item => <button key={item.key} type="button" aria-pressed={key === item.key} onClick={() => setKey(item.key)}>{item.label}</button>)}
    </div>
    {!result ? <p className="state" role="status">순위를 불러오는 중입니다.</p>
      : !result.data ? <p className="state" role="status">토스 순위를 사용할 수 없습니다.</p>
        : <>
          <QuoteStatus mode={result.failed ? 'failed' : result.kept ? 'delayed' : session?.phase === 'holiday' ? 'holiday' : closed ? 'closed' : 'observed'} observedAt={result.data.rankedAt} />
          <p className="heatmap-meta">{view.basis} · 토스증권{result.failed ? ' · 이전 값' : ''}</p>
          {result.data.rankings.length ? <ProgressiveList key={key} rows={result.data.rankings}>{visible => <ol className="stock-list ranking-list">{visible.map(row => <Row key={row.symbol} row={row} view={key} />)}</ol>}</ProgressiveList>
            : <p className="state" role="status">집계된 순위가 없습니다.</p>}
        </>}
  </section>
}
