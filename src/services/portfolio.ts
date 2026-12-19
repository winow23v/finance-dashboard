// Portfolio ledger math. Moving-average cost basis per instrument; realized P&L booked on sells.
// Currencies are never mixed: each currency gets its own totals (no FX conversion is invented).
export type Side = 'buy' | 'sell'
export type Transaction = {
  id: string; market: 'KR' | 'US'; exchange: string; symbol: string; name?: string
  side: Side; date: string; quantity: number; price: number; fee: number; tax?: number; currency: 'KRW' | 'USD'
  /** KRW per USD recorded by the server for this trade, with its publication; never replaced by a newer rate. */
  fxRate?: number; fxDate?: string; fxSource?: string
  /** Optional one-line review: why this trade was made, plus short tags such as 저평가 or 분할매수. */
  memo?: string; tags?: string[]
}
export type Holding = {
  key: string; market: 'KR' | 'US'; exchange: string; symbol: string; name?: string; currency: 'KRW' | 'USD'
  quantity: number; averageCost: number; costBasis: number; realizedPnl: number; fees: number
}
export type LedgerError = { id: string; reason: 'oversell' | 'invalid' | 'duplicate' }

const round = (value: number) => Math.round(value * 1e8) / 1e8
/** Fee and tax together: both raise the cost of a buy and lower the proceeds of a sale. */
export const charges = (tx: Pick<Transaction, 'fee' | 'tax'>) => tx.fee + (tx.tax ?? 0)
export const holdingKey = (tx: Pick<Transaction, 'market' | 'exchange' | 'symbol'>) => `${tx.market}:${tx.exchange}:${tx.symbol}`

export function validTransaction(tx: Transaction) {
  return Number.isFinite(tx.quantity) && tx.quantity > 0 && Number.isFinite(tx.price) && tx.price >= 0
    && Number.isFinite(tx.fee) && tx.fee >= 0 && (tx.tax === undefined || Number.isFinite(tx.tax) && tx.tax >= 0) && /^\d{4}-\d{2}-\d{2}$/.test(tx.date)
}

// The same stored record twice (same id and figures) is one trade. Two trades that only look alike keep their own ids.
const recordKey = (tx: Transaction) => [tx.id, holdingKey(tx), tx.side, tx.date, tx.quantity, tx.price, tx.fee, tx.tax ?? 0, tx.currency].join('|')

/** `applied` is the trades that count: every screen derives holdings and cash from this one list. */
/**
 * `ordered` keeps the given order as the order of execution (the challenge ledger, where the server fixes it): the daily
 * buys-before-sells rule below belongs to the date-only real and practice ledgers and is not applied to it.
 */
export function buildHoldings(transactions: readonly Transaction[], ordered = false): { holdings: Holding[]; errors: LedgerError[]; applied: Transaction[] } {
  const seen = new Set<string>()
  const applied: Transaction[] = []
  const errors: LedgerError[] = []
  const unique = transactions.filter(tx => {
    const key = recordKey(tx)
    if (!seen.has(key)) return !!seen.add(key)
    errors.push({ id: tx.id, reason: 'duplicate' })
    return false
  })
  const sequence = ordered ? unique : unique.sort((a, b) => a.date.localeCompare(b.date) || (a.side === b.side ? 0 : a.side === 'buy' ? -1 : 1))
  const map = new Map<string, Holding>()
  for (const tx of sequence) {
    if (!validTransaction(tx)) { errors.push({ id: tx.id, reason: 'invalid' }); continue }
    const key = holdingKey(tx)
    const holding = map.get(key) ?? { key, market: tx.market, exchange: tx.exchange, symbol: tx.symbol, name: tx.name, currency: tx.currency,
      quantity: 0, averageCost: 0, costBasis: 0, realizedPnl: 0, fees: 0 }
    if (tx.side === 'buy') {
      holding.costBasis = round(holding.costBasis + tx.quantity * tx.price + charges(tx))
      holding.quantity = round(holding.quantity + tx.quantity)
    } else {
      if (tx.quantity > holding.quantity + 1e-9) { errors.push({ id: tx.id, reason: 'oversell' }); map.set(key, holding); continue }
      const cost = holding.averageCost * tx.quantity
      holding.realizedPnl = round(holding.realizedPnl + tx.quantity * tx.price - charges(tx) - cost)
      holding.costBasis = round(holding.costBasis - cost)
      holding.quantity = round(holding.quantity - tx.quantity)
      if (holding.quantity === 0) holding.costBasis = 0
    }
    applied.push(tx)
    holding.fees = round(holding.fees + charges(tx))
    holding.averageCost = holding.quantity > 0 ? holding.costBasis / holding.quantity : 0
    map.set(key, holding)
  }
  return { holdings: [...map.values()], errors, applied }
}

export type Valued = Holding & { price: number | null; marketValue: number | null; unrealizedPnl: number | null; returnPercent: number | null }
export function valueHoldings(holdings: readonly Holding[], prices: Record<string, number | null | undefined>): Valued[] {
  return holdings.map(holding => {
    const price = prices[holding.key] ?? null
    const open = holding.quantity > 0
    const marketValue = open && price !== null ? round(price * holding.quantity) : null
    const unrealizedPnl = marketValue !== null ? round(marketValue - holding.costBasis) : null
    return { ...holding, price, marketValue, unrealizedPnl,
      returnPercent: unrealizedPnl !== null && holding.costBasis > 0 ? round(unrealizedPnl / holding.costBasis * 100) : null }
  })
}

export type Totals = { currency: 'KRW' | 'USD'; /** Cost of every open position, priced or not. */ openCost: number; costBasis: number; marketValue: number; unrealizedPnl: number; realizedPnl: number; returnPercent: number | null; priced: number; open: number }
export function totalsByCurrency(valued: readonly Valued[]): Totals[] {
  return (['KRW', 'USD'] as const).flatMap(currency => {
    const rows = valued.filter(row => row.currency === currency)
    if (!rows.length) return []
    const open = rows.filter(row => row.quantity > 0)
    const priced = open.filter(row => row.marketValue !== null)
    // Totals only cover positions that have a price; unpriced positions are counted separately.
    const cost = round(priced.reduce((sum, row) => sum + row.costBasis, 0))
    const value = round(priced.reduce((sum, row) => sum + (row.marketValue ?? 0), 0))
    const unrealized = round(value - cost)
    const openCost = round(open.reduce((sum, row) => sum + row.costBasis, 0))
    return [{ currency, openCost, costBasis: cost, marketValue: value, unrealizedPnl: unrealized, realizedPnl: round(rows.reduce((sum, row) => sum + row.realizedPnl, 0)),
      returnPercent: cost > 0 ? round(unrealized / cost * 100) : null, priced: priced.length, open: open.length }]
  })
}

const maxMemo = 120
const maxTags = 8
/** "#저평가 #실적, 분할매수" → ['저평가', '실적', '분할매수']: trimmed, deduplicated, at most 8 tags of 20 characters. */
export function parseTags(input: string): string[] {
  const tags = input.split(/[\s,#]+/).map(tag => tag.trim().slice(0, 20)).filter(Boolean)
  return [...new Set(tags)].slice(0, maxTags)
}

function reviewFields(item: Record<string, unknown>): Pick<Transaction, 'memo' | 'tags'> {
  const memo = typeof item.memo === 'string' ? item.memo.trim().slice(0, maxMemo) : ''
  const tags = Array.isArray(item.tags) ? parseTags(item.tags.filter((tag): tag is string => typeof tag === 'string').join(' ')) : []
  return { ...(memo ? { memo } : {}), ...(tags.length ? { tags } : {}) }
}

export function parseTransactions(value: unknown): Transaction[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is Transaction => !!item && typeof item === 'object'
    && typeof item.id === 'string' && (item.market === 'KR' || item.market === 'US') && typeof item.exchange === 'string' && typeof item.symbol === 'string'
    && (item.side === 'buy' || item.side === 'sell') && (item.currency === 'KRW' || item.currency === 'USD') && validTransaction(item as Transaction))
    .map(item => {
      const { memo: _memo, tags: _tags, ...rest } = item
      return { ...rest, ...reviewFields(item as unknown as Record<string, unknown>) }
    })
}

/** Average cost after an additional buy (fees included in cost, as in buildHoldings). Null for invalid input. */
export function averageAfterBuy(quantity: number, averageCost: number, addQuantity: number, addPrice: number, fee = 0): number | null {
  if (![quantity, averageCost, addQuantity, addPrice, fee].every(Number.isFinite) || quantity < 0 || averageCost < 0
    || addQuantity <= 0 || addPrice < 0 || fee < 0) return null
  return round((quantity * averageCost + addQuantity * addPrice + fee) / (quantity + addQuantity))
}

/** Price at which the position reaches the target return on its average cost. */
export function targetPrice(averageCost: number, targetReturnPercent: number): number | null {
  if (!Number.isFinite(averageCost) || averageCost <= 0 || !Number.isFinite(targetReturnPercent) || targetReturnPercent <= -100) return null
  return round(averageCost * (1 + targetReturnPercent / 100))
}

/** How much of what is held a valuation covers. 'none' must not be printed as a value of zero, 'partial' must say so. */
export const valuationCoverage = (open: number, unpriced: number) => !unpriced ? 'full' as const : unpriced >= open ? 'none' as const : 'partial' as const

/**
 * Combined KRW view of per-currency totals at one USD/KRW reference rate. This is a display conversion only:
 * the ledger keeps currencies separate, and without a rate the USD part is reported as unconverted.
 */
export function combinedKrw(totals: readonly Totals[], usdKrw: number | null | undefined) {
  const krw = totals.find(total => total.currency === 'KRW')
  const usd = totals.find(total => total.currency === 'USD')
  const rate = usdKrw && Number.isFinite(usdKrw) && usdKrw > 0 ? usdKrw : null
  if (usd && usd.priced > 0 && rate === null) return null
  const convert = (pick: (total: Totals) => number) => round((krw ? pick(krw) : 0) + (usd && rate ? pick(usd) * rate : 0))
  const costBasis = convert(total => total.costBasis)
  const unrealizedPnl = convert(total => total.unrealizedPnl)
  // What was paid for everything held. Unlike the valuation figures it needs no price, only the rate for a dollar position.
  const openCost = usd && usd.open > 0 && rate === null ? null : convert(total => total.openCost)
  return { openCost, marketValue: convert(total => total.marketValue), costBasis, unrealizedPnl,
    returnPercent: costBasis > 0 ? round(unrealizedPnl / costBasis * 100) : null, rate }
}

/** KRW value of each open, priced position: the only per-position figure the totals and the weight bar add up. */
export function krwPositions(valued: readonly Valued[], usdKrw: number | null | undefined) {
  const rate = usdKrw && Number.isFinite(usdKrw) && usdKrw > 0 ? usdKrw : null
  return valued.flatMap(row => {
    if (row.quantity <= 0 || row.marketValue === null || row.currency === 'USD' && rate === null) return []
    return [{ key: row.key, name: row.name ?? row.symbol, value: row.currency === 'USD' ? round(row.marketValue * (rate as number)) : row.marketValue }]
  })
}

/** 100% bar slices: the six largest positions and the rest together. */
export function allocation(valued: readonly Valued[], usdKrw: number | null | undefined) {
  const sorted = krwPositions(valued, usdKrw).sort((a, b) => b.value - a.value)
  const total = round(sorted.reduce((sum, row) => sum + row.value, 0))
  const rest = round(sorted.slice(6).reduce((sum, row) => sum + row.value, 0))
  return { total, slices: [...sorted.slice(0, 6), ...(rest > 0 ? [{ key: 'rest', name: '기타', value: rest }] : [])] }
}

/**
 * Practice-account total from the money topped up (`principal`). USD trades are paid from and returned to the same KRW
 * cash at the rate recorded on the trade (without one: the last reference publication on or before its date), so the total includes the FX gain or loss once.
 * Total is always cash plus the sum of the position values; any missing rate or price makes it null instead of a wrong number.
 */
export function paperSummary(transactions: readonly Transaction[], principal: number, valued: readonly Valued[],
  rates: readonly { observationDate: string; rate: number }[], currentRate: number | null | undefined) {
  let cash = principal
  let missingRates = 0
  for (const tx of buildHoldings(transactions).applied) {
    const amount = tx.side === 'buy' ? -(tx.quantity * tx.price + charges(tx)) : tx.quantity * tx.price - charges(tx)
    if (tx.currency === 'KRW') { cash += amount; continue }
    const rate = tx.fxRate ?? rateOn(rates, tx.date)
    if (rate === null) missingRates++
    else cash += amount * rate
  }
  const open = valued.filter(row => row.quantity > 0)
  const positions = krwPositions(valued, currentRate)
  const unpriced = open.filter(row => row.marketValue === null).length
  const complete = !missingRates && positions.length === open.length
  if (!complete) return { cash: missingRates ? null : round(cash), holdingsValue: null, total: null, pnl: null, returnPercent: null, missingRates, unpriced }
  const holdingsValue = round(positions.reduce((sum, row) => sum + row.value, 0))
  const total = round(cash + holdingsValue)
  return { cash: round(cash), holdingsValue, total, pnl: round(total - principal), returnPercent: principal > 0 ? round((total - principal) / principal * 100) : null, missingRates, unpriced }
}

/** Stock and cash shares of the practice account's total assets, in percent. Null when there is nothing to divide. */
export function assetShares(holdingsValue: number, cash: number) {
  const total = holdingsValue + Math.max(cash, 0)
  return total > 0 ? { stock: holdingsValue / total * 100, cash: Math.max(cash, 0) / total * 100 } : null
}

/**
 * The two shares as shown on screen: stock rounded to two decimals and cash as the remainder, so what is printed always adds up
 * to exactly 100.00%. Only the printed figures change; the shares given in (and every amount behind them) are never touched.
 */
export function displayShares(shares: { stock: number; cash: number }) {
  const stock = Math.min(10_000, Math.max(0, Math.round(shares.stock * 100)))
  return { stock: stock / 100, cash: (10_000 - stock) / 100 }
}

/**
 * Printed percentages of a list of amounts that add up to exactly 100.00 (largest remainder, in hundredths of a percent).
 * Null when there is nothing to divide, so an empty or unpriced list never prints a made-up 100%.
 */
export function displayWeights(values: readonly number[]): number[] | null {
  const amounts = values.map(value => Number.isFinite(value) && value > 0 ? value : 0)
  const total = amounts.reduce((sum, value) => sum + value, 0)
  if (!(total > 0)) return null
  const exact = amounts.map(value => value / total * 10_000)
  const parts = exact.map(Math.floor)
  let left = 10_000 - parts.reduce((sum, value) => sum + value, 0)
  exact.map((value, index) => ({ index, rest: value - parts[index] })).sort((a, b) => b.rest - a.rest || a.index - b.index)
    .forEach(({ index }) => { if (left > 0 && amounts[index] > 0) { parts[index]++; left-- } })
  return parts.map(value => value / 100)
}

/** Reference rate published on the date or up to 10 days before it (weekends and holidays); null outside the history. */
export function rateOn(rates: readonly { observationDate: string; rate: number }[], date: string): number | null {
  let found: { observationDate: string; rate: number } | undefined
  for (const point of rates) {
    if (point.observationDate <= date && (!found || point.observationDate > found.observationDate)) found = point
  }
  return found && Date.parse(date) - Date.parse(found.observationDate) <= 10 * 86_400_000 ? found.rate : null
}

/** Today's move of open positions from each holding's confirmed close-to-close change, per currency. */
export function dayChangeByCurrency(valued: readonly Valued[], changes: Record<string, number | null | undefined>) {
  return (['KRW', 'USD'] as const).flatMap(currency => {
    const open = valued.filter(row => row.currency === currency && row.quantity > 0)
    const known = open.filter(row => typeof changes[row.key] === 'number')
    if (!open.length) return []
    return [{ currency, amount: round(known.reduce((sum, row) => sum + row.quantity * (changes[row.key] as number), 0)), known: known.length, open: open.length }]
  })
}
