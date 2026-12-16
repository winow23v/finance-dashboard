// Simulated limit orders: parsing what the server sends and the plain arithmetic of the screens. The server decides whether
// an order is accepted and whether it fills; nothing here does.
import type { Side } from './portfolio.ts'
import { kstText, phaseLabels, type MarketWindow } from './challenge.ts'

export type OrderKind = 'paper' | 'challenge'
export type OrderStatus = 'accepted' | 'open' | 'filled' | 'cancelled' | 'expired' | 'rejected'
export type Order = {
  id: string; kind: OrderKind; market: 'KR' | 'US'; exchange: string; symbol: string; name?: string; side: Side
  quantity: number; limitPrice: number; currency: 'KRW' | 'USD'; status: OrderStatus; reason?: string; waitReason?: string
  reservedKrw: number; reservedQuantity: number; reserveFxRate?: number; reserveFxDate?: string
  placedAt: string; expiresAt: string; closedAt?: string
  fillPrice?: number; fillAmountKrw?: number; fillFxRate?: number; fillFxDate?: string; priceObservedAt?: string; tradeId?: string
}
export type OrderWindow = MarketWindow & { expiresAt: string | null }
export type OrdersView = {
  orders: Order[]; reservedKrw: number; serverTime: string
  sessions: { KR: OrderWindow; US: OrderWindow }
  trading: { allowed: boolean; reason: 'not-permitted' | 'unavailable' | null }
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const statuses = new Set(['accepted', 'open', 'filled', 'cancelled', 'expired', 'rejected'])

export function parseOrder(value: unknown): Order {
  const row = value as Record<string, unknown> | null
  if (!row || typeof row !== 'object' || typeof row.id !== 'string' || (row.kind !== 'paper' && row.kind !== 'challenge')
    || (row.market !== 'KR' && row.market !== 'US') || (row.side !== 'buy' && row.side !== 'sell') || !statuses.has(row.status as string)
    || !isNumber(row.quantity) || !isNumber(row.limitPrice) || !isNumber(row.reservedKrw) || !isNumber(row.reservedQuantity)
    || typeof row.placedAt !== 'string' || typeof row.expiresAt !== 'string') throw new Error('Invalid order')
  const text = (key: string) => typeof row[key] === 'string' ? row[key] as string : undefined
  const num = (key: string) => isNumber(row[key]) ? row[key] as number : undefined
  return { id: row.id, kind: row.kind, market: row.market, exchange: String(row.exchange), symbol: String(row.symbol), name: text('name'), side: row.side,
    quantity: row.quantity, limitPrice: row.limitPrice, currency: row.market === 'US' ? 'USD' : 'KRW', status: row.status as OrderStatus,
    reason: text('reason'), waitReason: text('waitReason'), reservedKrw: row.reservedKrw, reservedQuantity: row.reservedQuantity,
    reserveFxRate: num('reserveFxRate'), reserveFxDate: text('reserveFxDate'), placedAt: row.placedAt, expiresAt: row.expiresAt, closedAt: text('closedAt'),
    fillPrice: num('fillPrice'), fillAmountKrw: num('fillAmountKrw'), fillFxRate: num('fillFxRate'), fillFxDate: text('fillFxDate'),
    priceObservedAt: text('priceObservedAt'), tradeId: text('tradeId') }
}

function parseWindow(value: unknown): OrderWindow {
  const item = (value ?? {}) as Record<string, unknown>
  const time = (entry: unknown) => typeof entry === 'string' && Number.isFinite(Date.parse(entry)) ? entry : null
  const phase = item.phase === 'pre' || item.phase === 'regular' || item.phase === 'after' ? item.phase : null
  return { phase, known: item.known === true, closesAt: time(item.closesAt), nextOpen: time(item.nextOpen), expiresAt: time(item.expiresAt) }
}

export function parseOrdersView(value: unknown): OrdersView {
  const body = value as Record<string, unknown> | null
  if (!body || !Array.isArray(body.orders) || !isNumber(body.reservedKrw) || typeof body.serverTime !== 'string') throw new Error('Invalid orders')
  const sessions = (body.sessions ?? {}) as Record<string, unknown>
  const trading = (body.trading ?? {}) as Record<string, unknown>
  return { orders: body.orders.map(parseOrder), reservedKrw: body.reservedKrw, serverTime: body.serverTime,
    sessions: { KR: parseWindow(sessions.KR), US: parseWindow(sessions.US) },
    trading: { allowed: trading.allowed === true, reason: trading.reason === 'not-permitted' ? 'not-permitted' : trading.allowed === true ? null : 'unavailable' } }
}

export const isActive = (order: Order) => order.status === 'accepted' || order.status === 'open'
export const statusLabels: Record<OrderStatus, string> = { accepted: '접수', open: '미체결', filled: '체결 완료', cancelled: '취소', expired: '만료', rejected: '거절' }
const reasonLabels: Record<string, string> = {
  INSUFFICIENT_CASH: '주문 가능 현금 부족', OVERSELL: '매도 가능 수량 부족', TRADE_LIMIT: '거래 기록 한도 초과',
  ACCOUNT_RESET: '계좌 초기화로 취소', CHALLENGE_ABANDONED: '챌린지 중도 포기로 취소', CHALLENGE_ENDED: '챌린지 종료로 만료',
  FX_SHORTFALL: '가격 조건은 충족했지만 현재 환율로는 현금이 부족해 대기 중', CASH_SHORTFALL: '가격 조건은 충족했지만 현금이 부족해 대기 중',
}
/** The extra line under an order's status, when there is something to say. */
export function orderNote(order: Order): string | null {
  if (isActive(order)) return order.waitReason ? reasonLabels[order.waitReason] ?? null : null
  return order.reason ? reasonLabels[order.reason] ?? null : null
}

/** Shares of one stock that open sell orders hold. */
export function reservedShares(orders: readonly Order[], stock: { market: string; exchange: string; symbol: string }): number {
  return orders.reduce((sum, order) => sum + (isActive(order) && order.side === 'sell'
    && order.market === stock.market && order.exchange === stock.exchange && order.symbol === stock.symbol ? order.reservedQuantity : 0), 0)
}

/** What changed for the member between two reads: orders that were waiting and have now ended on their own. */
export function endedSince(before: readonly Order[], after: readonly Order[]) {
  const waiting = new Set(before.filter(isActive).map(order => order.id))
  return after.filter(order => waiting.has(order.id) && (order.status === 'filled' || order.status === 'expired'))
}

/** Trades of filled orders that the account on screen does not show yet, whether or not the fill was seen happening. */
export function missingFills(orders: readonly Order[], shown: ReadonlySet<string>): string[] {
  return orders.flatMap(order => order.status === 'filled' && order.tradeId && !shown.has(order.tradeId) ? [order.tradeId] : [])
}

/** Won a buy order will reserve: the same rounding as the server. Null while the rate is unknown. */
export function reserveEstimate(quantity: number, price: number, rate: number | null): number | null {
  if (!(quantity > 0) || !(price > 0) || !rate) return null
  return Math.ceil(Math.round(quantity * price * rate * 1e6) / 1e6)
}

/** The most whole shares whose reservation at this price fits in `availableKrw`. */
export function maxReservableQuantity(availableKrw: number, price: number, rate: number | null): number {
  if (!(availableKrw > 0) || !(price > 0) || !rate || !(rate > 0)) return 0
  const most = Math.floor(availableKrw / (price * rate))
  // A price being typed can be absurdly small: a count that is not a safe integer cannot be stepped down.
  if (!Number.isSafeInteger(most)) return 0
  // Only rounding separates `most` from the answer, so a few steps are enough.
  for (let count = most; count > 0 && count > most - 8; count--) if (reserveEstimate(count, price, rate)! <= availableKrw) return count
  return 0
}

export type LimitGateInput = {
  view: OrdersView | undefined; now: number; stock: { market: 'KR' | 'US' } | null; side: Side
  quantity: string; price: string; sellable: number; availableKrw: number | null; rate: number | null
  /** Markets this account may trade, and the instant after which it may not trade at all. */
  markets?: 'KR' | 'US' | 'KR_US'; endsAt?: string; saving: boolean
}
export type LimitGate = { ok: boolean; label: string; reason: string }

/** Whether a limit order may be sent now, and the one label the button shows. The server re-checks all of it. */
export function limitGate(input: LimitGateInput): LimitGate {
  const no = (label: string, reason = label): LimitGate => ({ ok: false, label, reason })
  const { view, stock, side } = input
  if (input.saving) return no('등록 중…', '주문을 등록하는 중입니다.')
  if (input.endsAt && Date.parse(input.endsAt) <= input.now) return no('거래 종료', '종료된 챌린지에서는 주문할 수 없습니다.')
  if (!view) return no('주문 정보 확인 중', '주문 정보를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.')
  if (!view.trading.allowed) return view.trading.reason === 'not-permitted'
    ? no('거래 권한 없음', '이 계정에서는 지정가 주문 권한이 없습니다.') : no('시세 연결 안 됨', '서버 시세가 연결되지 않아 지금은 주문할 수 없습니다.')
  if (!stock) return no('종목 선택 필요', '종목을 검색해 선택해 주세요.')
  if (input.markets && input.markets !== 'KR_US' && input.markets !== stock.market) return no('선택하지 않은 시장', '이 챌린지에서 선택하지 않은 시장입니다.')
  const window = view.sessions[stock.market]
  if (!window.phase || !window.closesAt || input.now >= Date.parse(window.closesAt)) return !window.phase && !window.known
    ? no('거래 일정 미확정', '공식 거래 일정이 확정되지 않았습니다.') : no('거래시간 외', '지금은 거래시간이 아닙니다. 장 시작 전 예약 주문은 지원하지 않습니다.')
  const price = Number(input.price)
  if (!input.price.trim() || !(price > 0)) return no('지정가 입력 필요', '지정 가격을 입력해 주세요.')
  const scale = stock.market === 'KR' ? 1 : 10_000
  if (Math.abs(Math.round(price * scale) / scale - price) > 1e-12) return no('지정가 확인 필요', stock.market === 'KR' ? '국내 종목의 지정가는 원 단위 정수입니다.' : '미국 종목의 지정가는 소수 넷째 자리까지 입력할 수 있습니다.')
  const count = Number(input.quantity)
  if (!input.quantity.trim() || !Number.isInteger(count) || count < 1) return no('수량 입력 필요', '수량은 1주 이상의 정수로 입력해 주세요.')
  if (side === 'sell') {
    if (count > input.sellable) return no('매도 가능 수량 초과', '매도 가능 수량보다 많이 주문할 수 없습니다.')
  } else {
    const need = reserveEstimate(count, price, stock.market === 'US' ? input.rate : 1)
    // Without a rate on screen the server still judges the amount with its own.
    if (need !== null && input.availableKrw !== null && need > input.availableKrw) return no('주문 가능 현금 초과', '주문 금액이 주문 가능 현금을 초과합니다.')
  }
  return { ok: true, label: side === 'buy' ? '지정가 매수 주문' : '지정가 매도 주문', reason: '' }
}

/** Milliseconds until a session next opens or closes, by the server's clock; null when no such moment is known. */
export function nextSessionChange(view: OrdersView, elapsed: number): number | null {
  const now = Date.parse(view.serverTime) + elapsed
  const ahead = [view.sessions.KR, view.sessions.US].flatMap(window => [window.closesAt, window.nextOpen])
    .flatMap(time => time && Date.parse(time) > now ? [Date.parse(time) - now] : [])
  return ahead.length ? Math.min(...ahead) : null
}

/** When an order placed now would stop waiting, as text; null outside a session. */
export function validityText(window: OrderWindow | undefined, endsAt?: string): string | null {
  if (!window?.phase || !window.expiresAt) return null
  const until = endsAt && Date.parse(endsAt) < Date.parse(window.expiresAt) ? endsAt : window.expiresAt
  return `당일 · ${kstText(until)}(KST)까지`
}
export const phaseText = (window: OrderWindow | undefined) => window?.phase ? phaseLabels[window.phase] : null

const errorMessages: Record<string, string> = {
  QUOTES_NOT_PERMITTED: '시세 제공 조건이 확인될 때까지 이 계정에서는 지정가 주문을 할 수 없습니다.',
  MARKET_CLOSED: '현재 거래 가능 시간이 아니어서 주문을 등록하지 않았습니다.',
  MARKET_NOT_ALLOWED: '이 챌린지에서 선택하지 않은 시장입니다.',
  CALENDAR_UNAVAILABLE: '공식 거래일 일정이 확정되지 않아 주문을 등록할 수 없습니다.',
  QUOTE_UNAVAILABLE: '이 종목의 시세를 확인하지 못해 주문을 등록하지 않았습니다. 잠시 후 다시 시도해 주세요.',
  FX_UNAVAILABLE: '적용할 환율을 확인하지 못해 주문을 등록하지 않았습니다.',
  INSUFFICIENT_CASH: '주문 가능 현금이 부족해 주문이 거절되었습니다.',
  OVERSELL: '매도 가능 수량이 부족해 주문이 거절되었습니다. 다른 미체결 매도 주문을 확인해 주세요.',
  ORDER_LIMIT: '미체결 주문이 너무 많습니다. 기존 주문을 취소한 뒤 다시 시도해 주세요.',
  ORDER_FILLED: '이미 체결된 주문이라 취소할 수 없습니다.',
  ORDER_EXPIRED: '유효기간이 종료된 주문입니다. 예약은 해제되었습니다.',
  ORDER_CLOSED: '이미 종료된 주문입니다.',
  ORDER_NOT_FOUND: '주문을 찾을 수 없습니다. 최신 내용을 확인해 주세요.',
  ACCOUNT_NOT_FOUND: '계좌를 찾을 수 없습니다. 최신 내용을 확인해 주세요.',
  ACCOUNT_CLOSED: '초기화된 계좌입니다. 최신 내용을 확인해 주세요.',
  CHALLENGE_ENDED: '챌린지 기간이 끝나 더 이상 주문할 수 없습니다.',
  CHALLENGE_ABANDONED: '중도 포기한 챌린지에서는 주문할 수 없습니다.',
  REQUEST_REUSED: '이미 처리된 요청과 내용이 다릅니다. 화면을 새로고침해 주세요.',
  INVALID_ORDER: '종목, 수량과 지정 가격을 확인해 주세요.',
  MEMBER_RATE_LIMITED: '요청이 많습니다. 잠시 후 다시 시도해 주세요.',
  ORDERS_UNAVAILABLE: '주문 저장소에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.',
}
export class OrderError extends Error {
  code: string
  constructor(code: string) { super(code); this.code = code }
}
export function orderMessage(error: unknown): string {
  const code = error instanceof OrderError ? error.code : 'UNKNOWN'
  return errorMessages[code] ?? '처리 여부를 확인하지 못했습니다. 미체결 주문을 확인한 뒤 시도해 주세요.'
}
