import { integratedChange, newerTrade } from '../services/priceBasis'
import { useTossLastTrade, useTossLive } from '../services/useTossOwner'
import { useTossIndices } from '../services/tossIndicesShared'
import { usSession } from '../services/usSession'
import { Change } from './QuoteDisplay'
import { InfoTip } from './InfoTip'

// Owner-only integrated trade price from the backend's single Toss WebSocket. Nothing is rendered when the owner API is not
// available, so ordinary members and un-activated deployments see no placeholder.
// The price is never presented as a regular-session close: it is labelled as an integrated (KRX+NXT) trade and the change rate
// is shown only against a reference close of a known trading date.
const phaseText: Record<string, string> = { connected: '연결됨', connecting: '연결 중', reconnecting: '재연결 중', idle: '대기', 'not-enabled': '비활성' }
const kst = (iso: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(iso))

export function LiveTossQuote({ symbol, reference, market = 'KR' }: {
  symbol: string; market?: 'KR' | 'US'
  reference?: { price: number; change: number | null; tradingDate: string } | null
}) {
  const live = useTossLive([symbol.toUpperCase()])
  const rest = useTossLastTrade(symbol.toUpperCase())
  // With no trade to show, a closed market says so instead of promising one. Each exchange is judged on its own calendar.
  const krPhase = useTossIndices(market === 'KR', 0)?.data?.session?.phase
  const usNow = market === 'US' ? usSession() : null
  const closedLabel = usNow ? (usNow.id === 'closed' ? usNow.label : null)
    : krPhase === 'holiday' ? '휴장' : krPhase === 'closed' ? '장 마감' : null
  const quote = live?.quotes.get(symbol.toUpperCase())
  // A live socket trade always stands. The REST timestamp is not confirmed to be a trade time, so it is
  // only used without a live value and is never labelled as one.
  const chosen = newerTrade<{ price: number; observedAt: string | null; currency: string | null }>(quote?.trade, quote?.live ? null : rest)
  if (!live && !chosen) return null
  const trade = chosen?.trade
  const fromStream = chosen?.via === 'stream'
  const connected = fromStream && Boolean(quote?.live)
  const move = trade?.observedAt && market === 'KR' ? integratedChange(trade.price, trade.observedAt, reference) : null
  return <div className="live-quote" role="status" data-live={connected} aria-live="off">
    <strong>{trade ? `${trade.price.toLocaleString('ko-KR')} ${trade.currency ?? ''}` : closedLabel ?? '체결 대기'}</strong>
    {move?.percent != null && move.change != null && <Change market="KR" quote={{ change: move.change, percent: move.percent }} detailed />}
    <span> · 통합 체결가 · {chosen && !fromStream ? '마지막 가격(REST 조회)' : live ? '웹소켓 ' + (phaseText[live.phase] ?? live.phase) : '대기'}</span>
    {trade && <span> · {trade.observedAt ? <>{fromStream ? '체결' : '시세 기준 시각'} <time dateTime={trade.observedAt}>{kst(trade.observedAt)} KST</time></> : '기준 시각 미제공'}
      {fromStream && !connected && quote?.trade && ` · 마지막 값(${Math.round(quote.trade.ageMs / 1000)}초 전, 실시간 아님)`}</span>}
    {move?.referencePrice != null && <span> · 등락 기준 {move.referenceKind === 'previous-close' ? '전일 종가' : `${move.referenceDate} KRX 종가`} {move.referencePrice.toLocaleString('ko-KR')}원</span>}
    {trade && move && move.percent == null && <span> · 확정 종가 기준일을 확인할 수 없어 등락률은 표시하지 않습니다</span>}
    {live?.resyncRequired && <span> · 재연결 후 REST 재확인 필요</span>}
    <InfoTip label="통합 체결가 안내"><p>토스증권 통합 시세(KRX+NXT)이며 체결 한 건에서는 거래소·세션이 구분되지 않습니다. 정규장 확정 종가가 아닙니다.</p></InfoTip>
  </div>
}
