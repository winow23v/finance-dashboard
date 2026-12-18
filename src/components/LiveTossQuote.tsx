import { newerTrade, selectQuote, type ConfirmedQuote, type SelectedQuote } from '../services/priceBasis'
import { useTossLastTrade, useTossLive } from '../services/useTossOwner'
import { useTossIndices } from '../services/tossIndicesShared'
import { usSession } from '../services/usSession'
import { formatAnalysisPrice } from '../services/analysisPrices'
import { Change } from './QuoteDisplay'
import { FlashValue } from './ui/FlashValue'
import { InfoTip } from './InfoTip'

// Owner-only integrated trade price from the backend's single Toss WebSocket. A stock page reads it once
// (useStockQuote) and hands the same result to the price header and to the connection line under the chart, so the two
// can never show different current prices. Non-owners and un-activated deployments get an empty state.
const phaseText: Record<string, string> = { connected: '연결됨', connecting: '연결 중', reconnecting: '재연결 중', idle: '대기', 'not-enabled': '비활성' }
const kst = (iso: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(iso))

type Trade = { price: number; observedAt: string | null; currency: string | null }
export type StockQuote = {
  market: 'KR' | 'US'
  /** The price the page shows: a later trade over the confirmed close, otherwise the confirmed close itself. */
  selected?: SelectedQuote
  trade: Trade | null; fromStream: boolean; connected: boolean; ageMs: number | null
  phase: string | null; resync: boolean; closedLabel: string | null
}

export function useStockQuote(symbol: string | null, market: 'KR' | 'US', confirmed: ConfirmedQuote | undefined): StockQuote {
  const code = symbol?.toUpperCase() ?? ''
  const live = useTossLive(code ? [code] : [])
  const rest = useTossLastTrade(code)
  // With no trade to show, a closed market says so instead of promising one. Each exchange is judged on its own calendar.
  const session = useTossIndices(!!code && market === 'KR', 0)?.data?.session
  const usNow = market === 'US' ? usSession() : null
  const closedLabel = usNow ? (usNow.id === 'closed' ? usNow.label : null)
    : session?.phase === 'holiday' ? '휴장' : session?.phase === 'closed' ? '장 마감' : null
  const quote = live?.quotes.get(code)
  // A live socket trade always stands. The REST timestamp is not confirmed to be a trade time, so it is
  // only used without a live value and is never labelled as one.
  const chosen = newerTrade<Trade>(quote?.trade, quote?.live ? null : rest)
  const trade = chosen?.trade ?? null
  const fromStream = chosen?.via === 'stream'
  const previous = session?.date && session.previousBusinessDay ? { date: session.date, previous: session.previousBusinessDay } : null
  return { market, trade, fromStream, closedLabel,
    selected: selectQuote(market, confirmed, trade?.observedAt ? { price: trade.price, observedAt: trade.observedAt } : null, previous),
    connected: fromStream && Boolean(quote?.live), ageMs: fromStream ? quote?.trade?.ageMs ?? null : null,
    phase: live?.phase ?? null, resync: !!live?.resyncRequired }
}

const unit = (market: 'KR' | 'US') => market === 'KR' ? 'KRW' : 'USD'

/** The price block of a stock page header. */
export function StockPrice({ state, closeLabel, scope }: { state: StockQuote; closeLabel: string; scope?: string }) {
  const quote = state.selected
  if (!quote) return null
  const change = quote.change != null && quote.changePercent != null
    ? <Change market={state.market} won={state.market === 'KR'} quote={{ change: quote.change, percent: quote.changePercent }} detailed /> : null
  if (!quote.live) return <div className="analysis-price">
    <small>{closeLabel}</small>
    <strong className={state.market === 'US' ? 'us-quote-price' : undefined} title={String(quote.price)}>{formatAnalysisPrice(quote.price, unit(state.market))}</strong>
    {change}
  </div>
  const close = quote.confirmed
  // The provider does not tag a price with its session; the label is derived from the price's own timestamp.
  const session = state.market === 'US' ? usSession(new Date(quote.live.observedAt)) : null
  return <div className="analysis-price" data-live={state.connected}>
    <small>현재가{session && ' · ' + (session.id === 'closed' ? '정규·연장 세션 외' : session.label)}</small>
    <FlashValue as="strong" value={quote.price} scope={state.market + ':' + (scope ?? '')} className={state.market === 'US' ? 'us-quote-price' : undefined} title={String(quote.price)}>{formatAnalysisPrice(quote.price, unit(state.market))}</FlashValue>
    {change}
    <small className="analysis-price-basis">{state.fromStream ? '최근 체결' : '시세 기준'} <time dateTime={quote.live.observedAt}>{kst(quote.live.observedAt)} KST</time>
      <InfoTip label="현재가 데이터 출처">
        <p>토스증권 {state.fromStream ? '통합 체결가(웹소켓)' : '마지막 가격(REST 조회)'} · 거래일 {quote.tradingDate}{state.market === 'KR' ? ' · KRX+NXT 통합이며 거래소·세션은 구분되지 않습니다.' : ''}</p>
        <p>{change ? '등락폭·등락률은 직전 거래일 확정 종가 대비입니다.' : '직전 거래일의 확정 종가를 같은 기준으로 확인할 수 없어 등락률을 표시하지 않습니다.'} 확정 종가가 아닙니다.</p>
      </InfoTip></small>
    {close && <small className="analysis-price-close">{change ? '전일 종가' : '확정 종가'} {formatAnalysisPrice(close.price, unit(state.market))} <time dateTime={close.tradingDate}>({close.tradingDate})</time></small>}
  </div>
}

/** Connection state under the chart. It repeats a price only when the header is not already showing that trade. */
/** `header`: a StockPrice is on screen above this line. Without one (no confirmed close) the trade is printed here. */
export function LiveTossQuote({ state, header = true }: { state: StockQuote; header?: boolean }) {
  const { trade } = state
  if (!state.phase && !trade) return null
  const headline = header && !!state.selected?.live
  return <div className="live-quote" role="status" data-live={state.connected} aria-live="off">
    {trade ? !headline && <strong>최근 체결 {trade.price.toLocaleString('ko-KR')} {trade.currency ?? ''} · </strong>
      : <strong>{state.closedLabel ?? '체결 대기'} · </strong>}
    <span>통합 체결가 · {trade && !state.fromStream ? '마지막 가격(REST 조회)' : state.phase ? '웹소켓 ' + (phaseText[state.phase] ?? state.phase) : '대기'}</span>
    {/* The header already carries the trade time while it shows this price. */}
    {trade && !headline && <span> · {trade.observedAt ? <>{state.fromStream ? '체결' : '시세 기준 시각'} <time dateTime={trade.observedAt}>{kst(trade.observedAt)} KST</time></> : '기준 시각 미제공'}</span>}
    {trade && state.fromStream && !state.connected && state.ageMs !== null && <span> · 마지막 값({Math.round(state.ageMs / 1000)}초 전, 실시간 아님)</span>}
    {state.resync && <span> · 재연결 후 REST 재확인 필요</span>}
    <InfoTip label="통합 체결가 안내"><p>토스증권 통합 시세(KRX+NXT)이며 체결 한 건에서는 거래소·세션이 구분되지 않습니다. 정규장 확정 종가가 아닙니다.</p></InfoTip>
  </div>
}
