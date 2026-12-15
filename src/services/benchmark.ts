import { charges, type Transaction } from './portfolio.ts'
import { previousUsTradingDay } from './usSession.ts'

/**
 * One observation of the account beside KOSPI, saved on this device. `invested` is the money put in so far, per currency.
 * `usdKrw` is the rate `value` was converted with (published on `usdKrwDate`). `usdAtTrade` is the part of the USD money
 * whose trade-date rate is known, in USD and in KRW at those rates.
 */
export type Snapshot = {
  date: string; value: number; invested: { KRW: number; USD: number }; kospi: number
  usdKrw?: number; usdKrwDate?: string; usdAtTrade?: { usd: number; krw: number }
}

/** Trade date → the reference rate fixed for it the first time it was seen. */
export type TradeRates = Record<string, { rate: number; observationDate: string }>

const dayMs = 86_400_000

export function parseTradeRates(value: unknown): TradeRates {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value as TradeRates).filter(([date, entry]) => /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(entry?.rate) && entry.rate > 0 && /^\d{4}-\d{2}-\d{2}$/.test(entry.observationDate)))
}

/**
 * Fixes a rate for each USD trade date that has none yet: the last publication on or before that day, at most 10 days
 * earlier (weekends and holidays). A rate once fixed is never replaced; a date outside the history stays without one.
 */
export function fixTradeRates(book: TradeRates, transactions: readonly Transaction[], history: readonly { observationDate: string; rate: number }[]): TradeRates {
  const added: TradeRates = {}
  for (const tx of transactions) {
    if (tx.currency !== 'USD' || book[tx.date] || added[tx.date]) continue
    let found: { observationDate: string; rate: number } | undefined
    for (const point of history) {
      if (point.observationDate <= tx.date && (!found || point.observationDate > found.observationDate)) found = point
    }
    if (found && Date.parse(tx.date) - Date.parse(found.observationDate) <= 10 * dayMs) added[tx.date] = { rate: found.rate, observationDate: found.observationDate }
  }
  return Object.keys(added).length ? { ...book, ...added } : book
}

/** The USD money that has a trade-date rate, in USD and in KRW. Excluded (invalid) trades are not counted. */
export function usdAtTradeRates(transactions: readonly Transaction[], excluded: ReadonlySet<string>, book: TradeRates) {
  const total = { usd: 0, krw: 0 }
  for (const tx of transactions) {
    const rate = tx.currency === 'USD' && !excluded.has(tx.id) ? book[tx.date]?.rate : undefined
    if (!rate) continue
    const amount = tx.side === 'buy' ? tx.quantity * tx.price + charges(tx) : -(tx.quantity * tx.price - charges(tx))
    total.usd += amount
    total.krw += amount * rate
  }
  return total
}

export const maxSnapshots = 500

/** Net money the ledger has put into positions (buys minus sale proceeds). */
export function netInvested(transactions: readonly Transaction[], excluded: ReadonlySet<string> = new Set()) {
  const total = { KRW: 0, USD: 0 }
  for (const tx of transactions) {
    if (excluded.has(tx.id)) continue
    total[tx.currency] += tx.side === 'buy' ? tx.quantity * tx.price + charges(tx) : -(tx.quantity * tx.price - charges(tx))
  }
  return total
}

export function parseSnapshots(value: unknown): Snapshot[] {
  const positive = (part: unknown) => typeof part === 'number' && Number.isFinite(part) && part > 0
  return !Array.isArray(value) ? [] : value.filter((row): row is Snapshot => !!row && /^\d{4}-\d{2}-\d{2}$/.test(row.date)
    && positive(row.value) && positive(row.kospi) && Number.isFinite(row.invested?.KRW) && Number.isFinite(row.invested?.USD) && (row.usdKrw === undefined || positive(row.usdKrw))
    && (row.usdAtTrade === undefined || Number.isFinite(row.usdAtTrade?.usd) && Number.isFinite(row.usdAtTrade?.krw)))
    .sort((a, b) => a.date.localeCompare(b.date))
}

/**
 * Adds the row of a new trading day. A day already saved keeps its first observation, so a later exchange rate does not
 * rewrite its return; only a changed ledger replaces it. A day older than the last saved one is ignored.
 */
export function addSnapshot(rows: readonly Snapshot[], next: Snapshot): Snapshot[] {
  const last = rows.at(-1)
  if (last && (next.date < last.date || next.date === last.date
    && next.invested.KRW === last.invested.KRW && next.invested.USD === last.invested.USD)) return [...rows]
  return [...rows.filter(row => row.date !== next.date), next].slice(-maxSnapshots)
}

/** The holding's price is older than what the trading day `day` (a KOSPI date) needs, so it is worth reading again. */
export function priceBehind(market: 'KR' | 'US', priceDate: string, day: string) {
  return priceDate < (market === 'KR' ? day : previousUsTradingDay(day))
}

/**
 * KR prices must be of the KOSPI day itself. A US session of that day ends after the Korean one, so the US session just
 * before it is also accepted; anything newer than the day is not that day's valuation.
 */
export function priceFitsDay(market: 'KR' | 'US', priceDate: string | null | undefined, day: string) {
  return !!priceDate && priceDate <= day && !priceBehind(market, priceDate, day)
}

export type HoldReason = 'no-benchmark' | 'loading' | 'no-price' | 'behind' | 'ahead' | 'no-fx' | 'trade-rate' | 'trade-rate-failed'
export type Hold = { reason: HoldReason; name?: string }

type DayInput = {
  kospi: { date: string; close: number } | undefined; value: number | null; invested: Snapshot['invested']
  usdKrw: number | null; usdKrwDate?: string; usdLedger: boolean; usdAtTrade?: Snapshot['usdAtTrade']; ratesLoading?: boolean; ratesFailed?: boolean
  holdings: readonly { name?: string; market: 'KR' | 'US'; priceDate: string | null | undefined; loading?: boolean }[]
}

/** Why today cannot be recorded yet; empty when it can. */
export function holdReasons({ kospi, value, usdKrw, usdLedger, ratesLoading, ratesFailed, holdings }: DayInput): Hold[] {
  if (!kospi) return [{ reason: 'no-benchmark' }]
  const holds = holdings.flatMap(({ name, market, priceDate, loading }): Hold[] => loading ? [{ reason: 'loading', name }]
    : !priceDate ? [{ reason: 'no-price', name }]
      : priceFitsDay(market, priceDate, kospi.date) ? [] : [{ reason: priceDate > kospi.date ? 'ahead' : 'behind', name }])
  if (usdLedger && !usdKrw) holds.push({ reason: 'no-fx' })
  if (ratesLoading) holds.push({ reason: 'trade-rate' })
  if (ratesFailed) holds.push({ reason: 'trade-rate-failed' })
  if (!holds.length && (value === null || !(value > 0))) holds.push({ reason: 'no-price' })
  return holds
}

/** Today's row, or null while anything needed for it is missing or of another day. */
export function dailySnapshot(input: DayInput): Snapshot | null {
  const { kospi, value, invested, usdKrw, usdKrwDate, usdAtTrade } = input
  if (!kospi || value === null || holdReasons(input).length) return null
  return { date: kospi.date, value, invested, kospi: kospi.close,
    ...(usdKrw ? { usdKrw, ...(usdKrwDate ? { usdKrwDate } : {}) } : {}), ...(usdAtTrade ? { usdAtTrade } : {}) }
}

/**
 * Daily-observation approximation of a time-weighted return from the first comparable day: money added or taken out
 * between two saved days is removed before comparing, so a new purchase is not counted as a gain. USD money is converted
 * at its trade-date rate where both rows carry it, otherwise at the rate saved on the later row (`approximate`). A step
 * with neither cannot be computed: it is reported as `gap` and both lines start again after it.
 */
export function cumulativeReturns(rows: readonly Snapshot[]) {
  let growth = 1, start = 0, approximate = false
  let gap: { from: string; to: string } | null = null
  const accounts = rows.map((row, index) => {
    const previous = rows[index - 1]
    if (previous) {
      const usd = row.invested.USD - previous.invested.USD
      const dated = row.usdAtTrade && previous.usdAtTrade
        ? { usd: row.usdAtTrade.usd - previous.usdAtTrade.usd, krw: row.usdAtTrade.krw - previous.usdAtTrade.krw } : { usd: 0, krw: 0 }
      const rest = usd - dated.usd
      if (Math.abs(rest) > 1e-6 && !row.usdKrw) {
        gap = { from: previous.date, to: row.date }
        start = index
        growth = 1
        approximate = false
      } else {
        const converted = Math.abs(rest) > 1e-6 ? rest * row.usdKrw! : 0
        if (converted) approximate = true
        const flow = row.invested.KRW - previous.invested.KRW + dated.krw + converted
        growth *= Math.max(0, (row.value - flow) / previous.value)
      }
    }
    return (growth - 1) * 100
  })
  const points = rows.slice(start).map((row, index) => ({ date: row.date, account: accounts[start + index], kospi: (row.kospi / rows[start].kospi - 1) * 100 }))
  return { points, gap: gap as { from: string; to: string } | null, approximate }
}
