import type { Transaction } from './portfolio'
import { previousUsTradingDay } from './usSession.ts'

/**
 * One observation of the account beside KOSPI, saved on this device. `invested` is the money put in so far, per currency.
 * `usdKrw` is the rate `value` was converted with; it also converts the USD money added up to this row, for good.
 */
export type Snapshot = { date: string; value: number; invested: { KRW: number; USD: number }; kospi: number; usdKrw?: number }

export const maxSnapshots = 500

/** Net money the ledger has put into positions (buys minus sale proceeds). */
export function netInvested(transactions: readonly Transaction[], excluded: ReadonlySet<string> = new Set()) {
  const total = { KRW: 0, USD: 0 }
  for (const tx of transactions) {
    if (excluded.has(tx.id)) continue
    total[tx.currency] += tx.side === 'buy' ? tx.quantity * tx.price + tx.fee : -(tx.quantity * tx.price - tx.fee)
  }
  return total
}

export function parseSnapshots(value: unknown): Snapshot[] {
  const positive = (part: unknown) => typeof part === 'number' && Number.isFinite(part) && part > 0
  return !Array.isArray(value) ? [] : value.filter((row): row is Snapshot => !!row && /^\d{4}-\d{2}-\d{2}$/.test(row.date)
    && positive(row.value) && positive(row.kospi) && Number.isFinite(row.invested?.KRW) && Number.isFinite(row.invested?.USD) && (row.usdKrw === undefined || positive(row.usdKrw)))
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

/** Today's row, or null while anything needed for it is missing or of another day. */
export function dailySnapshot({ kospi, value, invested, usdKrw, usdLedger, holdings }: {
  kospi: { date: string; close: number } | undefined; value: number | null; invested: Snapshot['invested']
  usdKrw: number | null; usdLedger: boolean; holdings: readonly { market: 'KR' | 'US'; priceDate: string | null | undefined }[]
}): Snapshot | null {
  if (!kospi || value === null || !(value > 0) || usdLedger && !usdKrw
    || !holdings.every(holding => priceFitsDay(holding.market, holding.priceDate, kospi.date))) return null
  return { date: kospi.date, value, invested, kospi: kospi.close, ...(usdKrw ? { usdKrw } : {}) }
}

/**
 * Cumulative returns from the first comparable day. The account is time-weighted: money added or taken out between two
 * saved days is removed before comparing, so a new purchase is not counted as a gain. USD money is converted with the
 * rate saved on the later row. Where no rate was saved the step cannot be computed: it is reported as `gap` and both
 * lines start again after it.
 */
export function cumulativeReturns(rows: readonly Snapshot[]) {
  let growth = 1, start = 0
  let gap: { from: string; to: string } | null = null
  const accounts = rows.map((row, index) => {
    const previous = rows[index - 1]
    if (previous) {
      const usd = row.invested.USD - previous.invested.USD
      if (Math.abs(usd) > 1e-6 && !row.usdKrw) {
        gap = { from: previous.date, to: row.date }
        start = index
        growth = 1
      } else {
        const flow = row.invested.KRW - previous.invested.KRW + (Math.abs(usd) > 1e-6 ? usd * row.usdKrw! : 0)
        growth *= Math.max(0, (row.value - flow) / previous.value)
      }
    }
    return (growth - 1) * 100
  })
  const points = rows.slice(start).map((row, index) => ({ date: row.date, account: accounts[start + index], kospi: (row.kospi / rows[start].kospi - 1) * 100 }))
  return { points, gap: gap as { from: string; to: string } | null }
}
