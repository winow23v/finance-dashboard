// Investment-challenge helpers: parsing what the server sends, and the plain arithmetic of the screen. The server is the
// only source of time, price and result; nothing here decides a trade, an end or a settlement.
import { buildHoldings, type Transaction } from './portfolio.ts'

export type ChallengeStatus = 'active' | 'finalizing' | 'completed' | 'abandoned'
export type ChallengeMarkets = 'KR' | 'US' | 'KR_US'
export type ChallengeTrade = Transaction & { executedAt: string; priceSource: string; priceObservedAt: string; amountKrw: number }
export type Challenge = {
  id: string; weeks: 1 | 2 | 4; markets: ChallengeMarkets; principal: number; cash: number; firstWeek: string
  startedAt: string; endsAt: string; status: ChallengeStatus; revision: number; abandonedAt?: string; settledAt?: string
  finalStockValue?: number; finalTotal?: number; pnl?: number; returnPercent?: number; tradeCount: number; serverTime: string
  result?: { positions: { market: string; symbol: string; price: number; tradingDate: string; source: string; basis: string }[]; fx?: { rate: number; date: string; source: string } | null }
  trades: ChallengeTrade[]
}
export type Offer = { weeks: 1 | 2 | 4; available: boolean; startsAt?: string; endsAt?: string; firstWeek?: string
  remainingDays?: { KR: number | null; US: number | null }; markets: Record<ChallengeMarkets, boolean> }
/** Where one market stands for the challenge, as the server judged it when the view was read. */
export type MarketWindow = { phase: 'pre' | 'regular' | 'after' | null; known: boolean; closesAt: string | null; nextOpen: string | null }
export type ChallengeSessions = { KR: MarketWindow; US: MarketWindow }
export type ChallengeView = { serverTime: string; sessions: ChallengeSessions | null; amounts: number[]; defaultAmount: number; defaultWeeks: number; offers: Offer[]
  trading: { quotes: boolean; reason?: 'not-permitted' | 'unavailable' | null }; remaining: { KR: number | null; US: number | null } | null; current: Challenge | null; history: Challenge[] }

export const marketLabels: Record<ChallengeMarkets, string> = { KR: '국내', US: '미국', KR_US: '국내·미국' }
export const statusLabels: Record<ChallengeStatus, string> = { active: '진행 중', finalizing: '종료 처리 중', completed: '종료', abandoned: '중도 종료' }

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const kstDay = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10)

export function parseChallenge(value: unknown): Challenge {
  const item = value as Record<string, unknown> | null
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || ![1, 2, 4].includes(item.weeks as number)
    || !['KR', 'US', 'KR_US'].includes(item.markets as string) || !['active', 'finalizing', 'completed', 'abandoned'].includes(item.status as string)
    || !isNumber(item.principal) || !isNumber(item.cash) || !Number.isSafeInteger(item.revision) || typeof item.startedAt !== 'string'
    || typeof item.endsAt !== 'string' || !Array.isArray(item.trades) || !Number.isFinite(Date.parse(item.endsAt))) throw new Error('Invalid challenge')
  const trades = (item.trades as Record<string, unknown>[]).map(row => {
    if (!row || typeof row.id !== 'string' || !isNumber(row.quantity) || !isNumber(row.price) || typeof row.executedAt !== 'string'
      || (row.side !== 'buy' && row.side !== 'sell') || (row.market !== 'KR' && row.market !== 'US')) throw new Error('Invalid challenge trade')
    const fxRate = isNumber(row.fxRate) ? row.fxRate : undefined
    return { id: row.id, market: row.market, exchange: String(row.exchange), symbol: String(row.symbol), name: typeof row.name === 'string' ? row.name : undefined,
      side: row.side, date: kstDay(row.executedAt), quantity: row.quantity, price: row.price, fee: isNumber(row.fee) ? row.fee : 0, tax: isNumber(row.tax) ? row.tax : 0,
      currency: row.market === 'US' ? 'USD' : 'KRW', ...(fxRate && { fxRate, fxDate: String(row.fxDate), fxSource: String(row.fxSource) }),
      ...(typeof row.memo === 'string' && { memo: row.memo }), executedAt: row.executedAt, priceSource: String(row.priceSource),
      priceObservedAt: String(row.priceObservedAt), amountKrw: isNumber(row.amountKrw) ? row.amountKrw : 0 } satisfies ChallengeTrade
  })
  const num = (key: string) => isNumber(item[key]) ? item[key] as number : undefined
  const text = (key: string) => typeof item[key] === 'string' ? item[key] as string : undefined
  return { id: item.id, weeks: item.weeks as 1 | 2 | 4, markets: item.markets as ChallengeMarkets, principal: item.principal, cash: item.cash,
    firstWeek: String(item.firstWeek), startedAt: item.startedAt, endsAt: item.endsAt, status: item.status as ChallengeStatus, revision: item.revision as number,
    abandonedAt: text('abandonedAt'), settledAt: text('settledAt'), finalStockValue: num('finalStockValue'), finalTotal: num('finalTotal'), pnl: num('pnl'),
    returnPercent: num('returnPercent'), tradeCount: num('tradeCount') ?? trades.length, serverTime: text('serverTime') ?? '',
    result: item.result && typeof item.result === 'object' ? item.result as Challenge['result'] : undefined, trades }
}

/** Past challenges, the one that ended last first. A given-up challenge ended when it was given up. */
/** Given up before anything was executed: a cancelled entry. The server keeps it, the past records do not list it. */
export const isCancelledEntry = (item: { status: string; tradeCount: number }) => item.status === 'abandoned' && item.tradeCount === 0

export const pastChallenges = (history: readonly Challenge[]) =>
  [...history].sort((a, b) => Date.parse(b.abandonedAt ?? b.endsAt) - Date.parse(a.abandonedAt ?? a.endsAt))

/** `2026.12.15 ~ 12.19` (KST); the end carries its year only when it differs. */
export function periodText(item: Pick<Challenge, 'startedAt' | 'endsAt' | 'abandonedAt'>): string {
  const [start, end] = [item.startedAt, item.abandonedAt ?? item.endsAt].map(iso => kstDay(iso).replaceAll('-', '.'))
  return `${start} ~ ${end.slice(0, 4) === start.slice(0, 4) ? end.slice(5) : end}`
}

/** Whole days and hours left, or why there is no time left. `now` is the server's clock plus the time since it was read. */
export function remainingText(endsAt: string, now: number): string {
  const left = Date.parse(endsAt) - now
  if (!Number.isFinite(left)) return '—'
  if (left <= 0) return '종료'
  const minutes = Math.ceil(left / 60_000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  if (days > 0) return `${days}일 ${hours}시간 남음`
  if (hours > 0) return `${hours}시간 ${minutes % 60}분 남음`
  return `${minutes}분 남음`
}

const pad = (value: number) => String(value).padStart(2, '0')
/** Korean wall-clock text of an instant: `2026-12-25 03:00 (KST)`. */
export const phaseLabels = { pre: '프리마켓', regular: '정규장', after: '애프터마켓' } as const

/**
 * One line on whether a market can be traded now. Judged against `now` (the server clock carried forward), so a window that
 * has ended since the read is not shown as open; the next opening appears only when the server's calendar could place it.
 */
export function sessionLine(market: 'KR' | 'US', window: MarketWindow | null | undefined, now: number): string {
  const name = market === 'KR' ? '국내' : '미국'
  if (!window) return `${name} 거래 가능 여부를 확인하지 못했습니다.`
  if (window.phase && window.closesAt && now < Date.parse(window.closesAt)) return `${name} ${phaseLabels[window.phase]} 거래 가능 · ${kstText(window.closesAt)}(KST)까지`
  if (!window.phase && window.nextOpen && now < Date.parse(window.nextOpen)) return `${name} 지금은 거래 불가 · 다음 거래 시작 ${kstText(window.nextOpen)}(KST)`
  if (window.phase || window.nextOpen) return `${name} 거래 상태가 바뀌었을 수 있습니다. 새로고침해 확인해 주세요.`
  return `${name} 지금은 거래 불가 · ${window.known ? '다음 거래 시각은 공식 일정이 확인되면 안내됩니다.' : '공식 거래 일정이 확정되지 않았습니다.'}`
}

/**
 * The same judgment as `sessionLine`, split for the progress view: the trading state and, apart from it, the time that
 * matters next. Times always carry their date, because the next open is often another day.
 */
export function sessionParts(market: 'KR' | 'US', window: MarketWindow | null | undefined, now: number): { name: string; open: boolean; state: string; detail: string } {
  const name = market === 'KR' ? '국내' : '미국'
  const is = (state: string, detail = '', open = false) => ({ name, open, state, detail })
  if (!window) return is('확인 불가', '거래 가능 여부를 확인하지 못했습니다.')
  if (window.phase && window.closesAt && now < Date.parse(window.closesAt)) return is(`${phaseLabels[window.phase]} 거래 가능`, `${kstText(window.closesAt)}까지`, true)
  if (!window.phase && window.nextOpen && now < Date.parse(window.nextOpen)) return is('거래 불가', `다음 거래 시작 ${kstText(window.nextOpen)}`)
  if (window.phase || window.nextOpen) return is('확인 필요', '거래 상태가 바뀌었을 수 있습니다. 새로고침해 확인해 주세요.')
  return is('거래 불가', window.known ? '다음 거래 시각은 공식 일정이 확인되면 안내됩니다.' : '공식 거래 일정이 확정되지 않았습니다.')
}

export type TradeGate = { ok: boolean; label: string; reason: string }
export type TradeGateInput = {
  status: ChallengeStatus; endsAt: string; markets: ChallengeMarkets; now: number
  trading: { quotes: boolean; reason?: 'not-permitted' | 'unavailable' | null }
  sessions: ChallengeSessions | null; stock: { market: 'KR' | 'US' } | null
  side: 'buy' | 'sell'; quantity: string; held: number; saving: boolean
}

/**
 * Whether an order may be sent right now, and the one label the button shows. The screen and the submit handler both ask this,
 * so a stale screen cannot offer a trade the rules refuse. The server still re-checks the window, the quote and the cash.
 */
export function tradeGate(input: TradeGateInput): TradeGate {
  const no = (label: string, reason = label): TradeGate => ({ ok: false, label, reason })
  const { stock, side } = input
  if (input.saving) return no('체결 중…', '주문을 처리하는 중입니다.')
  if (input.status !== 'active' || Date.parse(input.endsAt) <= input.now) return no('거래 종료', '종료되었거나 중도 포기한 챌린지에서는 거래할 수 없습니다.')
  if (!input.trading.quotes) return input.trading.reason === 'not-permitted'
    ? no('거래 권한 없음', '이 계정에서는 챌린지 매매 권한이 없습니다.') : no('시세 연결 안 됨', '서버 시세가 연결되지 않아 지금은 매매할 수 없습니다.')
  if (!stock) return no('종목 선택 필요', '종목을 검색해 선택해 주세요.')
  if (input.markets !== 'KR_US' && input.markets !== stock.market) return no('선택하지 않은 시장', '이 챌린지에서 선택하지 않은 시장입니다.')
  const window = input.sessions?.[stock.market]
  if (!window) return no('거래시간 확인 중', '거래시간을 확인하지 못했습니다. 새로고침해 주세요.')
  const open = !!window.phase && !!window.closesAt && input.now < Date.parse(window.closesAt)
  if (!open) return !window.phase && !window.known ? no('거래 일정 미확정', '공식 거래 일정이 확정되지 않았습니다.')
    : no('거래시간 외', '지금은 거래시간이 아닙니다.')
  const count = Number(input.quantity)
  if (!input.quantity.trim() || !Number.isInteger(count) || count <= 0) return no('수량 입력 필요', '수량은 1주 이상의 정수로 입력해 주세요.')
  if (side === 'sell' && count > input.held) return no('매도 가능 수량 초과', '보유 수량보다 많이 매도할 수 없습니다.')
  return { ok: true, label: side === 'buy' ? '시장가 매수' : '시장가 매도', reason: '' }
}

export function kstText(iso: string): string {
  const time = new Date(Date.parse(iso) + 9 * 3_600_000)
  return `${time.getUTCFullYear()}-${pad(time.getUTCMonth() + 1)}-${pad(time.getUTCDate())} ${pad(time.getUTCHours())}:${pad(time.getUTCMinutes())}`
}

/** Open positions and the totals of the ledger: cash is the server's, stock value needs prices (null while any is missing). */
export function challengeFigures(challenge: Challenge, valued: readonly { quantity: number; marketValue: number | null; currency: 'KRW' | 'USD' }[], usdKrw: number | null) {
  const open = valued.filter(row => row.quantity > 0)
  const rate = usdKrw && usdKrw > 0 ? usdKrw : null
  const complete = open.every(row => row.marketValue !== null && (row.currency === 'KRW' || rate !== null))
  const stock = complete ? Math.round(open.reduce((sum, row) => sum + (row.marketValue as number) * (row.currency === 'USD' ? rate as number : 1), 0)) : null
  const total = stock === null ? null : Math.round(challenge.cash + stock)
  return { stock, total, pnl: total === null ? null : total - challenge.principal,
    returnPercent: total === null ? null : Math.round((total - challenge.principal) / challenge.principal * 1e6) / 1e4 }
}

/** Realized profit per currency from the ledger (average-cost method, as the portfolio screen does). */
export function realizedByCurrency(trades: readonly Transaction[]) {
  const out: Record<'KRW' | 'USD', number> = { KRW: 0, USD: 0 }
  for (const holding of buildHoldings([...trades], true).holdings) out[holding.currency] += holding.realizedPnl
  return out
}

const errorMessages: Record<string, string> = {
  QUOTES_NOT_PERMITTED: '시세 제공 조건이 확인될 때까지 이 계정에서는 챌린지 매매를 할 수 없습니다. 참가와 조회는 가능합니다.',
  ALREADY_RUNNING: '이미 참가 중인 챌린지가 있습니다. 한 번에 하나만 참가할 수 있습니다.',
  CALENDAR_UNAVAILABLE: '공식 거래일 일정이 확정되지 않은 기간이 포함되어 참가할 수 없습니다. 다른 기간이나 시장을 선택해 주세요.',
  PERIOD_UNAVAILABLE: '선택한 기간으로는 시작할 수 없습니다. 최신 일정을 다시 불러와 주세요.',
  MARKET_CLOSED: '현재 해당 종목의 거래 가능 시간이 아닙니다. 지원되는 프리마켓·정규장·애프터마켓 시간에만 모의 매매할 수 있습니다.',
  MARKET_NOT_ALLOWED: '이 챌린지에서 선택하지 않은 시장입니다.',
  STALE_QUOTE: '현재 거래시간이지만 체결에 필요한 유효한 시세를 확인하지 못했습니다.',
  QUOTE_UNAVAILABLE: '현재 거래시간이지만 체결에 필요한 유효한 시세를 확인하지 못했습니다.',
  FX_UNAVAILABLE: '적용할 환율을 확인하지 못해 거래하지 않았습니다. 잠시 후 다시 시도해 주세요.',
  INSUFFICIENT_CASH: '주문 가능 현금이 부족합니다.',
  OVERSELL: '보유 수량보다 많이 매도할 수 없습니다.',
  CHALLENGE_ENDED: '챌린지 기간이 끝나 더 이상 거래할 수 없습니다.',
  CHALLENGE_ABANDONED: '중도 포기한 챌린지는 거래할 수 없습니다.',
  CHALLENGE_NOT_FOUND: '챌린지를 찾을 수 없습니다. 최신 내용을 확인해 주세요.',
  REVISION_CONFLICT: '다른 기기에서 챌린지가 바뀌었습니다. 최신 내용을 불러왔으니 확인해 주세요.',
  REQUEST_REUSED: '이미 처리된 요청과 내용이 다릅니다. 화면을 새로고침해 주세요.',
  TRADE_LIMIT: '이 챌린지에서 기록할 수 있는 거래 수를 넘었습니다.',
  INVALID_TRADE: '종목과 수량을 확인해 주세요. 수량은 1주 이상의 정수입니다.',
  INVALID_CHALLENGE: '참가 조건을 확인해 주세요.',
  MEMBER_RATE_LIMITED: '요청이 많습니다. 잠시 후 다시 시도해 주세요.',
  CHALLENGE_UNAVAILABLE: '챌린지 저장소에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.',
}
export class ChallengeError extends Error {
  code: string; symbol?: string
  constructor(code: string, symbol?: string) { super(code); this.code = code; this.symbol = symbol }
}
export function challengeMessage(error: unknown): string {
  const code = error instanceof ChallengeError ? error.code : 'UNKNOWN'
  return errorMessages[code] ?? '처리 여부를 확인하지 못했습니다. 다시 불러온 내용을 확인한 뒤 시도해 주세요.'
}
