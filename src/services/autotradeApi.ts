// Paper auto-trading (owner only). The server runs the strategy and decides every booking; this file reads what it stored and sends the
// owner's explicit commands. Nothing is calculated or kept in browser storage, and a change is shown only after the server confirmed it.
import { fetchForMember } from './memberTransport.ts'

export type AutoMode = 'dry_run' | 'paper'
export type AutoStatus = 'running' | 'paused' | 'stopped'
export type AutoOrderStatus = 'simulated' | 'planned' | 'filled' | 'held' | 'cancelled'
export type AutoOrder = {
  id: string; symbol: string; name?: string; side: 'buy' | 'sell'; reason: string; signalDate: string; signalClose: number; status: AutoOrderStatus
  holdReason?: string; budget?: number; fillDate?: string; fillPrice?: number; fillQuantity?: number; amount?: number; pnl?: number; gapPercent?: number
}
export type AutoPosition = { symbol: string; name?: string; quantity: number; avgPrice: number; cost: number; entryDate: string }
export type AutoValuation = { day: string; cash: number; positionsValue: number; equity: number }
export type AutoRun = { at: string; date: string | null; status: string; filled: number; held: number; notes: string[]; ms?: number; examined?: number; judged?: number; declined?: number }
export type AutoAccount = {
  id: string; name: string; market: 'KR' | 'US'; currency: 'KRW' | 'USD'; mode: AutoMode; status: AutoStatus; strategies: string[]; symbols: string[] | null
  initialCash: number; cash: number; maxPerSymbol: number; maxPositions: number; stopLossPercent: number | null; takeProfitPercent: number | null
  maxHoldDays: number | null; exitOnRelease: boolean; entryMode: 'new' | 'met'; stopReason: string | null; lastRun: AutoRun | null
  positions: AutoPosition[]; orders: AutoOrder[]; valuations: AutoValuation[]
}
export type AutoView = { enabled: boolean; accounts: AutoAccount[] }
export type AutoDraft = {
  name: string; market: 'KR' | 'US'; strategies: string[]; symbols: string[] | null; initialCash: number; maxPerSymbol: number; maxPositions: number
  stopLossPercent: number | null; takeProfitPercent: number | null; maxHoldDays: number | null; exitOnRelease: boolean
}

export class AutoTradeError extends Error {
  code: string
  constructor(code: string) { super(code); this.code = code }
}

export function autoMessage(error: unknown): string {
  switch (error instanceof AutoTradeError ? error.code : 'UNKNOWN') {
    case 'AUTOTRADE_DISABLED': return '서버에서 자동매매가 켜져 있지 않아 시작할 수 없습니다. (서버 설정 AUTOTRADE_ENABLED)'
    case 'ACCOUNT_EXISTS': return '같은 시장에 진행 중인 자동매매 계좌가 이미 있습니다. 종료한 뒤 새로 만들 수 있습니다.'
    case 'ACCOUNT_STOPPED': return '종료된 계좌는 바꿀 수 없습니다.'
    case 'ACCOUNT_RUNNING': return '실행 중에는 모드를 바꿀 수 없습니다. 먼저 일시정지해 주세요.'
    case 'ACCOUNT_NOT_FOUND': return '계좌를 찾을 수 없습니다.'
    case 'INVALID_ACCOUNT': return '설정 값을 확인해 주세요.'
    case 'AUTOTRADE_UNAVAILABLE': return '자동매매 저장소에 연결하지 못했습니다. 계좌가 없는 것이 아니라 확인하지 못한 상태입니다.'
    default: return '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.'
  }
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const num = (value: unknown) => isNumber(value) ? value : undefined
const text = (value: unknown) => typeof value === 'string' ? value : undefined
const rec = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}

function parseOrder(value: unknown): AutoOrder {
  const row = rec(value)
  if (typeof row.id !== 'string' || (row.side !== 'buy' && row.side !== 'sell') || typeof row.status !== 'string' || !isNumber(row.signal_close)) throw new Error('Invalid order')
  return { id: row.id, symbol: String(row.symbol), name: text(row.name), side: row.side, reason: String(row.reason), signalDate: String(row.signal_date), signalClose: row.signal_close,
    status: row.status as AutoOrderStatus, holdReason: text(row.hold_reason), budget: num(row.budget), fillDate: text(row.fill_date), fillPrice: num(row.fill_price),
    fillQuantity: num(row.fill_quantity), amount: num(row.amount), pnl: num(row.pnl), gapPercent: num(row.gap_percent) }
}

export function parseAccount(value: unknown): AutoAccount {
  const row = rec(value)
  if (typeof row.id !== 'string' || (row.market !== 'KR' && row.market !== 'US') || !isNumber(row.cash) || !isNumber(row.initialCash)
    || (row.mode !== 'dry_run' && row.mode !== 'paper') || !['running', 'paused', 'stopped'].includes(row.status as string)
    || !Array.isArray(row.positions) || !Array.isArray(row.orders) || !Array.isArray(row.valuations) || !Array.isArray(row.strategies)) throw new Error('Invalid account')
  const run = row.lastRun ? rec(row.lastRun) : null
  return { id: row.id, name: String(row.name), market: row.market, currency: row.market === 'US' ? 'USD' : 'KRW', mode: row.mode, status: row.status as AutoStatus,
    strategies: row.strategies.map(String), symbols: Array.isArray(row.symbols) ? row.symbols.map(String) : null, initialCash: row.initialCash, cash: row.cash,
    maxPerSymbol: Number(row.maxPerSymbol), maxPositions: Number(row.maxPositions), stopLossPercent: num(row.stopLossPercent) ?? null,
    takeProfitPercent: num(row.takeProfitPercent) ?? null, maxHoldDays: num(row.maxHoldDays) ?? null, exitOnRelease: row.exitOnRelease !== false,
    entryMode: row.entryMode === 'met' ? 'met' : 'new', stopReason: text(row.stopReason) ?? null,
    lastRun: run && typeof run.at === 'string' ? { at: run.at, date: text(run.date) ?? null, status: String(run.status), filled: Number(run.filled ?? 0), held: Number(run.held ?? 0),
      notes: Array.isArray(run.notes) ? run.notes.map(String) : [], ms: num(run.ms), examined: num(run.examined), judged: num(run.judged),
      declined: Array.isArray(run.declined) ? run.declined.length : undefined } : null,
    positions: row.positions.map(item => { const p = rec(item); return { symbol: String(p.symbol), name: text(p.name), quantity: Number(p.quantity), avgPrice: Number(p.avgPrice), cost: Number(p.cost), entryDate: String(p.entryDate) } }),
    orders: row.orders.map(parseOrder),
    valuations: row.valuations.map(item => { const v = rec(item); return { day: String(v.day), cash: Number(v.cash), positionsValue: Number(v.positionsValue), equity: Number(v.equity) } }) }
}

async function refusal(response: Response) {
  const body = await response.json().catch(() => null) as { code?: unknown } | null
  return new AutoTradeError(typeof body?.code === 'string' ? body.code : 'UNKNOWN')
}

export async function loadAutoTrading(userId: string, signal?: AbortSignal): Promise<AutoView> {
  const response = await fetchForMember(userId, '/api/v1/autotrade', { method: 'GET', signal })
  if (!response.ok) throw await refusal(response)
  const body = rec(await response.json())
  if (!Array.isArray(body.accounts)) throw new Error('Invalid autotrade')
  return { enabled: body.enabled === true, accounts: body.accounts.map(parseAccount) }
}

async function send(userId: string, path: string, body?: unknown): Promise<AutoAccount> {
  const response = await fetchForMember(userId, '/api/v1/autotrade' + path, { method: 'POST', ...(body !== undefined && { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }) })
  if (!response.ok) throw await refusal(response)
  return parseAccount(rec(await response.json()).account)
}
export const createAutoAccount = (userId: string, draft: AutoDraft) => send(userId, '/accounts', draft)
export const controlAutoAccount = (userId: string, account: string, action: 'start' | 'pause' | 'halt' | 'stop') => send(userId, `/accounts/${account}/${action}`)
export const setAutoMode = (userId: string, account: string, mode: AutoMode) => send(userId, `/accounts/${account}/mode`, { mode })

export const statusLabels: Record<AutoStatus, string> = { running: '실행 중', paused: '일시정지', stopped: '종료' }
export const modeLabels: Record<AutoMode, string> = { dry_run: '검증 모드 (신호·예상 주문만 기록)', paper: '모의 자동매매 (가상 자금으로 체결)' }
export const orderStatusLabels: Record<AutoOrderStatus, string> = { simulated: '신호 기록', planned: '체결 대기', filled: '체결', held: '보류', cancelled: '취소' }
export const reasonLabels: Record<string, string> = { signal: '매수 신호', stop: '손절', take: '익절', release: '신호 해제', 'hold-days': '최대 보유 기간' }
export const holdLabels: Record<string, string> = { HALTED: '거래정지', PRICE_BASIS_CHANGED: '분할 등으로 가격 기준이 바뀌어 보류', INSUFFICIENT_CASH: '현금 부족', POSITION_LIMIT: '보유 종목 한도', ALREADY_HELD: '이미 보유', OVERSELL: '보유 수량 없음',
  PAUSED: '일시정지로 취소', EMERGENCY_STOP: '긴급 중지로 취소', ACCOUNT_STOPPED: '종료로 취소' }
export const noteLabels: Record<string, string> = { CANDIDATE_DATA_UNAVAILABLE: '후보 종목의 일봉을 판단에 쓸 수 없어 신규 신호를 확인하지 못했습니다.', DATA_DELAYED: '일봉 수집이 최신이 아니어서 신규 주문을 보류했습니다.', DATA_PARTIAL: '일봉 수집이 아직 일부만 끝나 신규 주문을 보류했습니다.',
  VALUATION_PENDING: '일부 보유 종목의 최신 종가가 없어 평가를 미뤘습니다.', HOLDING_DATA_DELAYED: '일부 보유 종목의 일봉이 최신이 아니어서 매도 판단을 미뤘습니다.',
  FILL_DATA_UNAVAILABLE: '체결에 필요한 일봉을 읽지 못해 체결을 미뤘습니다.', PRICE_BASIS_CHANGED: '분할 등으로 가격 기준이 바뀐 보유 종목이 있어 해당 종목의 매도 판단을 멈췄습니다. 확인이 필요합니다.', OPEN_ALREADY_PASSED: '체결 기준인 다음 거래일 시가가 이미 지나 해당 신호는 주문하지 않았습니다.', CALENDAR_UNAVAILABLE: '거래일 정보를 확인할 수 없어 매수 체결을 미뤘습니다.', TAX_UNKNOWN: '공식 세율을 확인할 수 없는 매도가 있어 세금 없이 계산했습니다.' }

export type MarketStatus = { account: '미등록' | '서버 비활성화' | '실행 중' | '일시정지'; mode: AutoMode | null; checkedAt: string | null; analyzed: string | null; result: string }

/** One market's line on the screen, from what the server stored. Whatever the record cannot show is said to be unknown, never normal. */
export function marketStatus(view: AutoView, market: 'KR' | 'US'): MarketStatus {
  const account = view.accounts.find(item => item.market === market && item.status !== 'stopped')
  if (!account) return { account: '미등록', mode: null, checkedAt: null, analyzed: null, result: '자동매매 계좌 없음' }
  const run = account.lastRun
  const state = !view.enabled ? '서버 비활성화' : account.status === 'running' ? '실행 중' : '일시정지'
  const line = (result: string): MarketStatus => ({ account: state, mode: account.mode, checkedAt: run?.at ?? null, analyzed: run?.date ?? null, result })
  const waiting = account.orders.filter(order => order.status === 'planned').length
  const pending = waiting ? `주문 대기 ${waiting}건` : ''
  // A pass that failed or could not read its bars comes first: a blocked order must not look like one waiting normally.
  const trouble = run?.status === 'failed' ? '실행 오류' : run?.status === 'data-delayed' ? '데이터 수집 대기'
    : waiting && run?.notes.some(note => note === 'FILL_DATA_UNAVAILABLE' || note === 'CALENDAR_UNAVAILABLE') ? '체결 자료 확인 대기' : ''
  if (trouble) return line(pending ? `${trouble} · ${pending}` : trouble)
  if (waiting) return line(`${pending} · 다음 거래일 시가 체결`)
  if (!run) return line('점검 기록 없음')
  if (run.filled) return line(`체결 완료 ${run.filled}건`)
  const signals = account.orders.filter(order => order.signalDate === run.date && order.status !== 'cancelled').length
  if (signals) return line(`신호 분석 완료 · ${account.mode === 'dry_run' ? '신호 기록' : '주문'} ${signals}건`)
  if (run.notes.includes('OPEN_ALREADY_PASSED')) return line('신호 있음 · 시가가 지나 주문 안 함')
  if (run.declined) return line('신호 있음 · 한도·현금 부족으로 주문 안 함')
  if (run.judged) return line('매매 신호 없음')
  return line(run.examined === 0 ? '신규 판단 대상 없음' : '판단 내역 확인 불가')
}

/** The account's latest value: the last stored valuation, else the cash plus the cost of what is held (said so, never a guess of today's price). */
export function summaryOf(account: AutoAccount) {
  const last = account.valuations.at(-1)
  const cost = account.positions.reduce((sum, position) => sum + position.cost, 0)
  const total = last && last.cash === account.cash ? last.equity : account.cash + cost
  return { total, basis: last && last.cash === account.cash ? `${last.day} 종가` : '취득가', returnPercent: (total / account.initialCash - 1) * 100, positionsCost: cost }
}
