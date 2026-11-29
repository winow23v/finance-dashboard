import type { MarketIndex } from '../types/finance'

const matches = (a: MarketIndex, b: MarketIndex) => a.id === b.id && a.market === b.market && a.symbol === b.symbol

export function resolveIndexSnapshot(
  quotes: MarketIndex[] | null,
  prior: MarketIndex[] | null,
  previousDisplay: MarketIndex[] | null = null,
) {
  if (!quotes?.length) {
    if (!prior || !previousDisplay) return { display: quotes, valid: prior, restored: false }
    const known = new Map(prior.map(quote => [quote.id, quote]))
    const display = previousDisplay.map(quote => {
      if (quote.status === 'unavailable') return quote
      const previous = known.get(quote.id)
      const observed = previous && previous.status !== 'unavailable' && matches(previous, quote) ? previous : quote
      return { ...observed, status: 'stale' as const, reason: null }
    })
    const restored = display.some(quote => quote.status !== 'unavailable')
    return { display: restored ? display : quotes, valid: prior, restored }
  }

  const known = new Map((prior ?? []).filter((quote): quote is Exclude<MarketIndex, { status: 'unavailable' }> => quote.status !== 'unavailable').map(quote => [quote.id, quote]))
  let restored = false
  const display = quotes.map(quote => {
    const previous = known.get(quote.id)
    if (quote.status !== 'unavailable') {
      if (!previous || !matches(quote, previous) || quote.tradingDate >= previous.tradingDate) known.set(quote.id, quote)
      return quote
    }
    if (!previous || !matches(quote, previous)) return quote
    if (quote.reason !== 'not-published' && quote.reason !== 'provider-error' && quote.reason !== 'rate-limited'
      && quote.reason !== 'provider-not-configured') return quote
    restored = true
    return { ...previous, status: 'stale' as const, reason: quote.reason }
  })
  return { display, valid: known.size ? [...known.values()] : null, restored }
}
