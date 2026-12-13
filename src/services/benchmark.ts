import type { Transaction } from './portfolio'

/** One observation of the account beside KOSPI, saved on this device. `invested` is the money put in so far, per currency. */
export type Snapshot = { date: string; value: number; invested: { KRW: number; USD: number }; kospi: number }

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
    && positive(row.value) && positive(row.kospi) && Number.isFinite(row.invested?.KRW) && Number.isFinite(row.invested?.USD))
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** Adds or replaces the row of its trading day; an older day than the last saved one is ignored. */
export function addSnapshot(rows: readonly Snapshot[], next: Snapshot): Snapshot[] {
  const last = rows.at(-1)
  if (last && next.date < last.date) return [...rows]
  return [...rows.filter(row => row.date !== next.date), next].slice(-maxSnapshots)
}

/**
 * Cumulative returns from the first saved day. The account is time-weighted: money added or taken out between two saved
 * days is removed before comparing, so a new purchase is not counted as a gain.
 */
export function cumulativeReturns(rows: readonly Snapshot[], usdKrw: number | null) {
  let growth = 1
  return rows.map((row, index) => {
    const previous = rows[index - 1]
    if (previous) {
      const usd = row.invested.USD - previous.invested.USD
      const flow = row.invested.KRW - previous.invested.KRW + (usd && usdKrw ? usd * usdKrw : 0)
      growth *= Math.max(0, (row.value - flow) / previous.value)
    }
    return { date: row.date, account: (growth - 1) * 100, kospi: (row.kospi / rows[0].kospi - 1) * 100 }
  })
}
