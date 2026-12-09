// Polling cadence for the owner's live Toss quotes (pure, unit tested).
// The API keeps a watch lease of 20 s per browser, so a poll slower than LEASE_SAFE_MS would drop the subscription.
export const LEASE_SAFE_MS = 15_000
const FRESH_TRADE_MS = 60_000

type Quote = { live: boolean; trade: { ageMs: number } | null }

export const QUIET_POLLS_BEFORE_SLOWING = 5

export function isTrading(quotes: readonly Quote[] | null) {
  return !!quotes?.some(quote => quote.live && quote.trade !== null && quote.trade.ageMs <= FRESH_TRADE_MS)
}

/**
 * Fast polling while a watched symbol is trading, and for the first few polls after the page opens or the symbols change
 * (the socket may still be connecting). After QUIET_POLLS_BEFORE_SLOWING polls without a recent trade (closed market, holiday)
 * the cadence drops to the slowest one that still keeps the lease. A refused or failed poll slows down at once.
 */
export function nextPollDelay(baseMs: number, quotes: readonly Quote[] | null, quietPolls: number): number {
  if (baseMs >= LEASE_SAFE_MS) return baseMs
  if (!quotes) return LEASE_SAFE_MS
  return isTrading(quotes) || quietPolls < QUIET_POLLS_BEFORE_SLOWING ? baseMs : LEASE_SAFE_MS
}
