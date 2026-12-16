// Investment scorecard figures from one account's ledger. One account at a time: real, practice and challenge ledgers are never added up.
// Everything here is derived from recorded trades (average-cost method, the same as the holdings view); nothing is estimated.
// Where a figure needs data that is not stored (a rate that was never recorded, a daily valuation series) it is null, never a guess.
import { charges, holdingKey, validTransaction, type Transaction } from './portfolio.ts'

const round = (value: number) => Math.round(value * 1e8) / 1e8

export type ClosedTrade = {
  id: string; key: string; market: 'KR' | 'US'; currency: 'KRW' | 'USD'; symbol: string; name?: string; date: string; quantity: number
  /** Proceeds minus fees and tax minus the average cost of the shares sold, in the trade currency. */
  pnl: number; cost: number; returnPercent: number | null
  /** KRW view. For a USD trade: the stock part at the buy rate and the currency part; both null when a rate was never recorded. */
  pnlKrw: number | null; stockKrw: number | null; fxKrw: number | null
}
type Lot = { quantity: number; cost: number; costKrw: number | null }
export type OpenPosition = { key: string; market: 'KR' | 'US'; currency: 'KRW' | 'USD'; symbol: string; name?: string; quantity: number; cost: number; costKrw: number | null }

/** Replays the ledger in execution order. `ordered` keeps the given order (challenge); otherwise buys come before sells within a day. */
export function replayLedger(transactions: readonly Transaction[], ordered = false) {
  const sequence = ordered ? [...transactions] : [...transactions].sort((a, b) => a.date.localeCompare(b.date) || (a.side === b.side ? 0 : a.side === 'buy' ? -1 : 1))
  const lots = new Map<string, Lot & { tx: Transaction }>()
  const closed: ClosedTrade[] = []
  let applied = 0
  let boughtKrw: number | null = 0
  const refused: string[] = []
  const seen = new Set<string>()
  for (const tx of sequence) {
    if (seen.has(tx.id) || !validTransaction(tx)) { refused.push(tx.id); continue }
    seen.add(tx.id)
    const key = holdingKey(tx)
    const lot = lots.get(key) ?? { quantity: 0, cost: 0, costKrw: 0, tx }
    const usd = tx.currency === 'USD'
    if (tx.side === 'buy') {
      const amount = tx.quantity * tx.price + charges(tx)
      lot.quantity = round(lot.quantity + tx.quantity)
      lot.cost = round(lot.cost + amount)
      // A USD buy without a recorded rate makes the KRW cost of this position unknown for good: the current rate is never substituted.
      boughtKrw = usd ? (boughtKrw === null || !tx.fxRate ? null : round(boughtKrw + amount * tx.fxRate)) : boughtKrw === null ? null : round(boughtKrw + amount)
      lot.costKrw = usd ? (lot.costKrw === null || !tx.fxRate ? null : round(lot.costKrw + amount * tx.fxRate)) : round((lot.costKrw ?? 0) + amount)
    } else {
      if (tx.quantity > lot.quantity + 1e-9) { refused.push(tx.id); lots.set(key, lot); continue }
      const share = tx.quantity / lot.quantity
      const cost = lot.cost * share
      const proceeds = tx.quantity * tx.price - charges(tx)
      const pnl = round(proceeds - cost)
      let pnlKrw: number | null = null, stockKrw: number | null = null, fxKrw: number | null = null
      if (!usd) pnlKrw = pnl
      else if (lot.costKrw !== null && tx.fxRate) {
        const acquisitionRate = lot.costKrw / lot.cost
        pnlKrw = round(proceeds * tx.fxRate - lot.costKrw * share)
        stockKrw = round(pnl * acquisitionRate)
        fxKrw = round(proceeds * (tx.fxRate - acquisitionRate))
      }
      closed.push({ id: tx.id, key, market: tx.market, currency: tx.currency, symbol: tx.symbol, name: tx.name, date: tx.date, quantity: tx.quantity, pnl, cost: round(cost),
        returnPercent: cost > 0 ? round(pnl / cost * 100) : null, pnlKrw, stockKrw, fxKrw })
      lot.costKrw = lot.costKrw === null ? null : round(lot.costKrw * (1 - share))
      lot.cost = round(lot.cost - cost)
      lot.quantity = round(lot.quantity - tx.quantity)
      if (lot.quantity === 0) { lot.cost = 0; lot.costKrw = 0 }
    }
    lot.tx = tx
    applied++
    lots.set(key, lot)
  }
  const open: OpenPosition[] = [...lots.entries()].filter(([, lot]) => lot.quantity > 0).map(([key, lot]) => ({
    key, market: lot.tx.market, currency: lot.tx.currency, symbol: lot.tx.symbol, name: lot.tx.name, quantity: lot.quantity, cost: lot.cost, costKrw: lot.costKrw }))
  return { closed, open, applied, refused, boughtKrw }
}

export type TradeStats = {
  /** Sells counted (every sale that closed shares), and those that could not be put in KRW. */
  count: number; wins: number; losses: number; flat: number; winRate: number | null
  averageWin: number | null; averageLoss: number | null; payoffRatio: number | null; profitFactor: number | null
  realized: number; best: ClosedTrade | null; worst: ClosedTrade | null
}

/** Statistics over sells, in the unit chosen by `pick`. Sells without a value in that unit are left out and counted in `excluded`. */
export function tradeStats(closed: readonly ClosedTrade[], pick: (trade: ClosedTrade) => number | null): TradeStats & { excluded: number } {
  const rows = closed.flatMap(trade => { const value = pick(trade); return value === null ? [] : [{ trade, value }] })
  const wins = rows.filter(row => row.value > 0), losses = rows.filter(row => row.value < 0)
  const sum = (items: typeof rows) => round(items.reduce((total, row) => total + row.value, 0))
  const averageWin = wins.length ? round(sum(wins) / wins.length) : null
  const averageLoss = losses.length ? round(sum(losses) / losses.length) : null
  const ranked = [...rows].sort((a, b) => b.value - a.value)
  return {
    count: rows.length, wins: wins.length, losses: losses.length, flat: rows.length - wins.length - losses.length, excluded: closed.length - rows.length,
    winRate: rows.length ? round(wins.length / rows.length * 100) : null, averageWin, averageLoss,
    payoffRatio: averageWin !== null && averageLoss !== null ? round(averageWin / Math.abs(averageLoss)) : null,
    profitFactor: wins.length && losses.length ? round(sum(wins) / Math.abs(sum(losses))) : null,
    realized: sum(rows), best: ranked.length && ranked[0].value > 0 ? ranked[0].trade : null, worst: ranked.length && ranked[ranked.length - 1].value < 0 ? ranked[ranked.length - 1].trade : null,
  }
}

export type FxSplit = { stockKrw: number; fxKrw: number; totalKrw: number; positions: number; unknown: number }
/**
 * USD stock P&L against currency P&L in KRW, for realized sells and open positions together. For each piece of USD holding with
 * local cost C bought at average rate r0 and local value V at rate r1: total = V*r1 - C*r0, stock = (V - C)*r0, currency = V*(r1 - r0),
 * so stock + currency is exactly the KRW result. A piece with no recorded buy or sell rate is counted in `unknown` and left out.
 */
export function fxSplit(closed: readonly ClosedTrade[], open: readonly OpenPosition[], prices: Record<string, number | null | undefined>, usdKrw: number | null | undefined): FxSplit {
  let stockKrw = 0, fxKrw = 0, positions = 0, unknown = 0
  for (const trade of closed) {
    if (trade.currency !== 'USD') continue
    if (trade.stockKrw === null || trade.fxKrw === null) unknown++
    else { stockKrw += trade.stockKrw; fxKrw += trade.fxKrw; positions++ }
  }
  const rate = usdKrw && Number.isFinite(usdKrw) && usdKrw > 0 ? usdKrw : null
  for (const position of open) {
    if (position.currency !== 'USD') continue
    const price = prices[position.key]
    if (position.costKrw === null || rate === null || price === null || price === undefined) { unknown++; continue }
    const value = price * position.quantity
    const r0 = position.costKrw / position.cost
    stockKrw += (value - position.cost) * r0
    fxKrw += value * (rate - r0)
    positions++
  }
  return { stockKrw: round(stockKrw), fxKrw: round(fxKrw), totalKrw: round(stockKrw + fxKrw), positions, unknown }
}

export type AccountResult = {
  realizedKrw: number | null; unrealizedKrw: number | null; totalKrw: number | null; baseKrw: number | null; returnPercent: number | null
  /** What is missing when a figure is null, in words for the screen. */
  gaps: string[]
}
/**
 * The account result in KRW from the ledger alone. `base` is what the return is measured against: the money put in for a practice
 * account or a challenge (top-ups and the entry amount are never profit), or, for the real account that has no deposit record,
 * the total bought at the recorded rates. Each part is null, and the reason listed, if a rate or a price it needs is missing.
 */
export function accountResult(ledger: ReturnType<typeof replayLedger>, prices: Record<string, number | null | undefined>, usdKrw: number | null | undefined,
  base: { kind: 'principal'; amount: number } | { kind: 'bought' }): AccountResult {
  const gaps: string[] = []
  const rate = usdKrw && Number.isFinite(usdKrw) && usdKrw > 0 ? usdKrw : null
  const usdOpen = ledger.open.some(position => position.currency === 'USD')
  if (usdOpen && rate === null) gaps.push('현재 환율을 확인하지 못했습니다.')
  if (ledger.open.some(position => prices[position.key] === null || prices[position.key] === undefined)) gaps.push('현재 시세가 없는 보유 종목이 있습니다.')
  if (ledger.closed.some(trade => trade.currency === 'USD' && trade.pnlKrw === null) || ledger.open.some(position => position.currency === 'USD' && position.costKrw === null)) {
    gaps.push('거래 당시 환율이 기록되지 않은 미국 주식 거래가 있어 원화 손익에서 제외했습니다. 현재 환율로 대체하지 않습니다.')
  }
  const realizedParts = ledger.closed.map(trade => trade.pnlKrw)
  const realizedKrw = realizedParts.every(value => value !== null) ? round(realizedParts.reduce<number>((sum, value) => sum + (value as number), 0)) : null
  let unrealizedKrw: number | null = 0
  for (const position of ledger.open) {
    const price = prices[position.key]
    if (unrealizedKrw === null) break
    if (price === null || price === undefined || position.costKrw === null || (position.currency === 'USD' && rate === null)) { unrealizedKrw = null; break }
    unrealizedKrw = round(unrealizedKrw + price * position.quantity * (position.currency === 'USD' ? rate as number : 1) - position.costKrw)
  }
  const totalKrw = realizedKrw !== null && unrealizedKrw !== null ? round(realizedKrw + unrealizedKrw) : null
  const baseKrw = base.kind === 'principal' ? base.amount : ledger.boughtKrw
  return { realizedKrw, unrealizedKrw, totalKrw, baseKrw, gaps,
    returnPercent: totalKrw !== null && baseKrw !== null && baseKrw > 0 ? round(totalKrw / baseKrw * 100) : null }
}

export type IndexIssue = 'restricted' | 'rate-limited' | 'error' | 'insufficient' | 'out-of-range'
export type IndexReturn = { percent: number; from: { date: string; close: number }; to: { date: string; close: number }; source?: string }
  | { percent: null; issue: IndexIssue; reason: string }
/**
 * Price return of an index between two dates: the last close on or before each date. The base must exist on or before the start
 * date, otherwise the history does not cover the period and nothing is calculated. Currency: the index's own
 * (KRW points for KOSPI/KOSDAQ, USD points for S&P 500/NASDAQ); no exchange rate is applied.
 */
export function indexReturn(points: readonly { at: string; value: number }[], start: string, end: string): IndexReturn {
  const days = points.filter(point => point.value > 0 && Number.isFinite(Date.parse(point.at))).map(point => ({ date: point.at.slice(0, 10), close: point.value })).sort((a, b) => a.date.localeCompare(b.date))
  const at = (date: string) => days.filter(day => day.date <= date).at(-1)
  if (!days.length) return { percent: null, issue: 'insufficient', reason: '제공된 확정 일봉이 없습니다.' }
  const from = at(start), to = at(end)
  if (!from) return { percent: null, issue: 'out-of-range', reason: `지수 이력이 ${days[0]!.date}부터라 투자 시작일을 포함하지 않습니다.` }
  if (!to || to.date <= from.date) return { percent: null, issue: 'insufficient', reason: `${from.date} 이후의 확정 종가가 아직 없습니다.` }
  return { percent: round((to.close / from.close - 1) * 100), from, to }
}

type IndexPoints = readonly { at: string; value: number }[]
/** A read of one provider's history: its points, or why it could not be read. */
export type IndexRead = { points: IndexPoints } | { error: unknown }

/**
 * KOSPI/KOSDAQ return. The official KRX closes are used when they cover the period and reach (nearly) its end, including
 * today once KRX has published it. Otherwise the whole calculation moves to the Toss daily bars, whose bar of `today`
 * may still be live and is left out. One return is always computed from one provider: the two are never spliced.
 */
export async function krIndexReturn(krx: IndexRead, toss: () => Promise<IndexRead>, start: string, end: string, today: string): Promise<IndexReturn> {
  const from = (read: IndexRead, source: string, keep: (date: string) => boolean): IndexReturn => {
    if ('error' in read) return indexFailure(read.error)
    const result = indexReturn(read.points.filter(point => keep(point.at.slice(0, 10))), start, end)
    return result.percent === null ? result : { ...result, source }
  }
  const official = from(krx, 'KRX 공식', date => date <= today)
  // Four days: a weekend plus one day of publication delay. An official series that ends earlier has stopped updating.
  if (official.percent !== null && Date.parse(end) - Date.parse(official.to.date) <= 4 * 86_400_000) return official
  const reference = from(await toss(), '토스 일봉', date => date < today)
  if (reference.percent !== null) return reference
  if (official.percent !== null) return official
  // Neither worked: a failed read is worth retrying, so it wins over "not enough history".
  const failed = [reference, official].find(result => result.percent === null && (result.issue === 'error' || result.issue === 'rate-limited'))
  return failed ?? reference
}

/** Why a history request failed, from its HTTP status. A failed request is never reported as "no history". */
export function indexFailure(error: unknown): IndexReturn {
  const status = typeof error === 'object' && error !== null && 'status' in error ? (error as { status: unknown }).status : undefined
  if (status === 401) return { percent: null, issue: 'restricted', reason: '로그인 세션을 확인해 주세요.' }
  if (status === 403) return { percent: null, issue: 'restricted', reason: '이 지수 이력은 관리자 계정에만 제공됩니다.' }
  if (status === 429) return { percent: null, issue: 'rate-limited', reason: '요청 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.' }
  return { percent: null, issue: 'error', reason: '지수 이력 조회에 실패했습니다. 이력이 없다는 뜻이 아닙니다.' }
}

const dayOf = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10)
/**
 * The last day a finished challenge was valued on: the later of its end (or give-up) day and the last close the settlement used.
 * The moment the server finished processing the settlement (settledAt) is bookkeeping, not a price date, and is never used.
 */
export function challengeValuationDay(challenge: { status: string; endsAt: string; abandonedAt?: string; result?: { positions: { tradingDate: string }[] } | null }): string {
  const ended = dayOf(challenge.status === 'abandoned' ? challenge.abandonedAt ?? challenge.endsAt : challenge.endsAt)
  const closes = (challenge.result?.positions ?? []).map(item => item.tradingDate).filter(Boolean).sort()
  const last = closes.at(-1)
  return last && last > ended ? last : ended
}
