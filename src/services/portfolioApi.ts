// The member's ledgers. The database is the only source: nothing here is written to browser storage, a write is shown only
// after the server confirmed it, and a failed read is never presented as an empty account.
import { fetchForMember, memberDataEpoch } from './memberTransport.ts'
import { onMemberDataReset } from './requestCache.ts'
import { removeLegacyPortfolioKeys } from '../storage/portfolioCleanup.ts'
import { parseTransactions, type Transaction } from './portfolio.ts'

export type AccountKind = 'real' | 'paper'
export type CashEntry = { id: string; kind: 'initial_topup' | 'topup'; amount: number; date: string; createdAt: string }
export type AccountState = { id: string; kind: AccountKind; revision: number; transactions: Transaction[]; cash: CashEntry[] }
export type TradeInput = Pick<Transaction, 'market' | 'exchange' | 'symbol' | 'name' | 'side' | 'date' | 'quantity' | 'price' | 'fee' | 'tax' | 'memo' | 'tags'>
export type PortfolioView = { userId?: string; data?: Record<AccountKind, AccountState>; loading: boolean; failed: boolean }

export const topupAmounts = [100_000, 300_000, 500_000, 1_000_000, 5_000_000, 10_000_000] as const
export const principalOf = (cash: readonly CashEntry[]) => cash.reduce((sum, entry) => sum + entry.amount, 0)

export function parseAccount(value: unknown, kind?: AccountKind): AccountState {
  const item = value as Record<string, unknown> | null
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || (item.status !== undefined && item.status !== 'active') || (item.kind !== 'real' && item.kind !== 'paper') || (kind && item.kind !== kind)
    || !Number.isSafeInteger(item.revision) || !Array.isArray(item.transactions) || !Array.isArray(item.cash)) throw new Error('Invalid portfolio')
  const transactions = parseTransactions(item.transactions.map(row => Object.fromEntries(Object.entries(row as object).filter(([, field]) => field !== null))))
  // A record that cannot be read would silently change every total, so the whole answer is refused.
  if (transactions.length !== item.transactions.length) throw new Error('Invalid portfolio trade')
  const cash = (item.cash as CashEntry[]).map(entry => {
    if (!entry || !(entry.amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) throw new Error('Invalid portfolio cash entry')
    return entry
  })
  return { id: item.id, kind: item.kind, revision: item.revision as number, transactions, cash }
}

export class PortfolioError extends Error {
  code: string; date?: string; symbol?: string
  constructor(code: string, date?: string, symbol?: string) {
    super(code)
    this.code = code; this.date = date; this.symbol = symbol
  }
}

export function portfolioMessage(error: unknown): string {
  const { code, date, symbol } = error instanceof PortfolioError ? error : new PortfolioError('UNKNOWN')
  switch (code) {
    case 'INSUFFICIENT_CASH': return `${date ? date + ' 기준 ' : ''}현금이 부족해 저장할 수 없습니다. 충전 전 날짜이거나, 이후 거래에 쓸 현금이 모자라게 됩니다.`
    case 'OVERSELL': return `${date ? date + '에 ' : ''}${symbol ?? '해당 종목'} 보유 수량이 모자라게 됩니다. 관련 매수·매도 기록을 확인해 주세요.`
    case 'REVISION_CONFLICT': return '다른 기기에서 계좌가 바뀌었습니다. 최신 내용을 불러왔으니 확인한 뒤 다시 시도해 주세요.'
    case 'ACCOUNT_CLOSED': case 'ACCOUNT_NOT_FOUND': case 'TRADE_NOT_FOUND': return '계좌나 기록이 이미 바뀌었습니다. 최신 내용을 확인해 주세요.'
    case 'FX_UNAVAILABLE': return '거래일 환율을 확인하지 못해 저장하지 않았습니다. 잠시 후 다시 시도해 주세요.'
    case 'FUTURE_DATE': return '미래 거래일은 기록할 수 없습니다.'
    case 'ORDER_FILLED_TRADE': return '지정가 주문으로 체결된 거래는 삭제하거나 내용을 바꿀 수 없습니다. 메모와 태그만 수정할 수 있습니다.'
    case 'TRADE_LIMIT': return '이 계좌에 기록할 수 있는 거래 수를 넘었습니다.'
    case 'PRINCIPAL_LIMIT': return '누적 충전 한도를 넘었습니다.'
    case 'INVALID_TRADE': case 'INVALID_AMOUNT': return '수량·가격·수수료·날짜를 확인해 주세요.'
    case 'MEMBER_RATE_LIMITED': return '요청이 많습니다. 잠시 후 다시 시도해 주세요.'
    case 'PORTFOLIO_UNAVAILABLE': return '계좌 저장소에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'
    default: return '저장 여부를 확인하지 못했습니다. 다시 불러온 내역을 확인한 뒤 시도해 주세요.'
  }
}

const staleAfterMs = 30_000
let view: PortfolioView = { loading: false, failed: false }
let loadedAt = 0
let writes = 0
let pending: Promise<void> | undefined
let ticket = 0 // the read in flight; an older one that answers late is ignored
const listeners = new Set<() => void>()
function publish(next: PortfolioView) {
  view = next
  for (const listener of listeners) listener()
}
// Sign-out, another account or lost access: nothing of the previous member stays on screen.
onMemberDataReset(() => { pending = undefined; loadedAt = 0; publish({ loading: false, failed: false }) })

export const portfolioView = () => view
export function subscribePortfolio(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

async function refusal(response: Response) {
  const body = await response.json().catch(() => null) as { code?: unknown; date?: string; symbol?: string } | null
  return new PortfolioError(typeof body?.code === 'string' ? body.code : 'UNKNOWN', body?.date, body?.symbol)
}

export function loadPortfolio(userId: string, force = false): Promise<void> {
  if (view.userId !== userId) { pending = undefined; loadedAt = 0; publish({ userId, loading: false, failed: false }) }
  if (pending) return pending
  if (!force && view.data && !view.failed && Date.now() - loadedAt < staleAfterMs) return Promise.resolve()
  const epoch = memberDataEpoch()
  const started = writes
  publish({ ...view, loading: true })
  const mine = ++ticket
  const request = (async () => {
    try {
      const response = await fetchForMember(userId, '/api/v1/portfolio', { method: 'GET' })
      if (!response.ok) throw await refusal(response)
      const body = await response.json() as Record<string, unknown>
      const data = { real: parseAccount(body.real, 'real'), paper: parseAccount(body.paper, 'paper') }
      if (epoch !== memberDataEpoch() || mine !== ticket) return
      // Only now is the database known to work for this member: the browser records from before it can go.
      removeLegacyPortfolioKeys(userId)
      pending = undefined
      // A write confirmed while this read was on its way is newer than what it carries.
      if (started !== writes) { publish({ ...view, loading: false }); return loadPortfolio(userId, true) }
      loadedAt = Date.now()
      publish({ userId, data, loading: false, failed: false })
    } catch {
      if (epoch !== memberDataEpoch() || mine !== ticket) return
      pending = undefined
      publish({ ...view, loading: false, failed: true })
    }
  })()
  pending = request
  return request
}

async function write(userId: string, account: AccountState, method: string, path: string, body?: unknown) {
  const epoch = memberDataEpoch()
  try {
    const response = await fetchForMember(userId, '/api/v1/portfolio/' + account.id + path, {
      method, ...(body !== undefined && { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
    })
    if (!response.ok) throw await refusal(response)
    const next = parseAccount((await response.json() as Record<string, unknown>).account, account.kind)
    if (epoch !== memberDataEpoch() || view.userId !== userId || !view.data) return
    writes++
    // Answers can arrive out of order: one for an account the screen has since replaced, or older than what it shows, is dropped.
    const shown = view.data[account.kind]
    if (shown.id !== account.id || (shown.id === next.id && next.revision < shown.revision)) return
    publish({ ...view, data: { ...view.data, [account.kind]: next } })
  } catch (error) {
    // Refused, or unknown whether it arrived: read what is stored before the member decides anything.
    // A read already on its way may be older than this write, so it is not waited for.
    if (epoch === memberDataEpoch()) { pending = undefined; void loadPortfolio(userId, true) }
    throw error instanceof PortfolioError ? error : new PortfolioError('UNKNOWN')
  }
}

// `requestId` identifies one intent: sending it again records nothing more.
export const createTrade = (userId: string, account: AccountState, requestId: string, trade: TradeInput) =>
  write(userId, account, 'POST', '/transactions', { requestId, trade })
export const updateTrade = (userId: string, account: AccountState, id: string, trade: TradeInput) =>
  write(userId, account, 'PATCH', '/transactions/' + id, { revision: account.revision, trade })
export const deleteTrade = (userId: string, account: AccountState, id: string) =>
  write(userId, account, 'DELETE', '/transactions/' + id + '?revision=' + account.revision)
export const topUp = (userId: string, account: AccountState, requestId: string, amount: number) =>
  write(userId, account, 'POST', '/topups', { requestId, amount })
export const resetAccount = (userId: string, account: AccountState) =>
  write(userId, account, 'POST', '/reset', { revision: account.revision })
