// Portfolio ledger math. Moving-average cost basis per instrument; realized P&L booked on sells.
// Currencies are never mixed: each currency gets its own totals (no FX conversion is invented).
export type Side = 'buy' | 'sell'
export type Transaction = {
  id: string; market: 'KR' | 'US'; exchange: string; symbol: string; name?: string
  side: Side; date: string; quantity: number; price: number; fee: number; currency: 'KRW' | 'USD'
  /** Optional one-line review: why this trade was made, plus short tags such as 저평가 or 분할매수. */
  memo?: string; tags?: string[]
}
export type Holding = {
  key: string; market: 'KR' | 'US'; exchange: string; symbol: string; name?: string; currency: 'KRW' | 'USD'
  quantity: number; averageCost: number; costBasis: number; realizedPnl: number; fees: number
}
export type LedgerError = { id: string; reason: 'oversell' | 'invalid' }

const round = (value: number) => Math.round(value * 1e8) / 1e8
export const holdingKey = (tx: Pick<Transaction, 'market' | 'exchange' | 'symbol'>) => `${tx.market}:${tx.exchange}:${tx.symbol}`

export function validTransaction(tx: Transaction) {
  return Number.isFinite(tx.quantity) && tx.quantity > 0 && Number.isFinite(tx.price) && tx.price >= 0
    && Number.isFinite(tx.fee) && tx.fee >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(tx.date)
}

export function buildHoldings(transactions: readonly Transaction[]): { holdings: Holding[]; errors: LedgerError[] } {
  const ordered = [...transactions].sort((a, b) => a.date.localeCompare(b.date) || (a.side === b.side ? 0 : a.side === 'buy' ? -1 : 1))
  const map = new Map<string, Holding>()
  const errors: LedgerError[] = []
  for (const tx of ordered) {
    if (!validTransaction(tx)) { errors.push({ id: tx.id, reason: 'invalid' }); continue }
    const key = holdingKey(tx)
    const holding = map.get(key) ?? { key, market: tx.market, exchange: tx.exchange, symbol: tx.symbol, name: tx.name, currency: tx.currency,
      quantity: 0, averageCost: 0, costBasis: 0, realizedPnl: 0, fees: 0 }
    if (tx.side === 'buy') {
      holding.costBasis = round(holding.costBasis + tx.quantity * tx.price + tx.fee)
      holding.quantity = round(holding.quantity + tx.quantity)
    } else {
      if (tx.quantity > holding.quantity + 1e-9) { errors.push({ id: tx.id, reason: 'oversell' }); map.set(key, holding); continue }
      const cost = holding.averageCost * tx.quantity
      holding.realizedPnl = round(holding.realizedPnl + tx.quantity * tx.price - tx.fee - cost)
      holding.costBasis = round(holding.costBasis - cost)
      holding.quantity = round(holding.quantity - tx.quantity)
      if (holding.quantity === 0) holding.costBasis = 0
    }
    holding.fees = round(holding.fees + tx.fee)
    holding.averageCost = holding.quantity > 0 ? holding.costBasis / holding.quantity : 0
    map.set(key, holding)
  }
  return { holdings: [...map.values()], errors }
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

export type Totals = { currency: 'KRW' | 'USD'; costBasis: number; marketValue: number; unrealizedPnl: number; realizedPnl: number; returnPercent: number | null; priced: number; open: number }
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
    return [{ currency, costBasis: cost, marketValue: value, unrealizedPnl: unrealized, realizedPnl: round(rows.reduce((sum, row) => sum + row.realizedPnl, 0)),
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
  return { marketValue: convert(total => total.marketValue), costBasis, unrealizedPnl,
    returnPercent: costBasis > 0 ? round(unrealizedPnl / costBasis * 100) : null, rate }
}

/**
 * Practice-account total from the KRW seed. USD trades are paid from and returned to the same KRW cash at the reference
 * rate of the trade date (the last publication on or before it), so the total includes the FX gain or loss once.
 * Any missing rate or price makes the result null instead of a wrong number.
 */
export function paperSummary(transactions: readonly Transaction[], seed: number, valued: readonly Valued[],
  rates: readonly { observationDate: string; rate: number }[], currentRate: number | null | undefined) {
  const excluded = new Set(buildHoldings(transactions).errors.map(error => error.id))
  let cash = seed
  let missingRates = 0
  for (const tx of transactions) {
    if (excluded.has(tx.id)) continue
    const amount = tx.side === 'buy' ? -(tx.quantity * tx.price + tx.fee) : tx.quantity * tx.price - tx.fee
    if (tx.currency === 'KRW') { cash += amount; continue }
    const rate = rateOn(rates, tx.date)
    if (rate === null) missingRates++
    else cash += amount * rate
  }
  const open = valued.filter(row => row.quantity > 0)
  const unpriced = open.filter(row => row.marketValue === null).length
  const needsRate = open.some(row => row.currency === 'USD')
  const complete = !missingRates && !unpriced && (!needsRate || !!currentRate)
  if (!complete) return { cash: missingRates ? null : round(cash), total: null, pnl: null, returnPercent: null, missingRates, unpriced }
  const total = round(open.reduce((sum, row) => sum + (row.marketValue as number) * (row.currency === 'USD' ? currentRate as number : 1), cash))
  return { cash: round(cash), total, pnl: round(total - seed), returnPercent: seed > 0 ? round((total - seed) / seed * 100) : null, missingRates, unpriced }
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
