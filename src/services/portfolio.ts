// Portfolio ledger math. Moving-average cost basis per instrument; realized P&L booked on sells.
// Currencies are never mixed: each currency gets its own totals (no FX conversion is invented).
export type Side = 'buy' | 'sell'
export type Transaction = {
  id: string; market: 'KR' | 'US'; exchange: string; symbol: string; name?: string
  side: Side; date: string; quantity: number; price: number; fee: number; currency: 'KRW' | 'USD'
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

export function parseTransactions(value: unknown): Transaction[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is Transaction => !!item && typeof item === 'object'
    && typeof item.id === 'string' && (item.market === 'KR' || item.market === 'US') && typeof item.exchange === 'string' && typeof item.symbol === 'string'
    && (item.side === 'buy' || item.side === 'sell') && (item.currency === 'KRW' || item.currency === 'USD') && validTransaction(item as Transaction))
}
