// Pure helpers for the trade sheet: which price may be pre-filled for a date, and how much may still be bought or sold.
// Nothing dated after the chosen trade date is ever offered as its price.
import { buildHoldings, charges, holdingKey, rateOn, type Transaction } from './portfolio.ts'

export type PricePoint = { date: string; close: number }
export type PriceInput = {
  date: string; today: string
  /** Unadjusted daily closes, any order. */
  closes: readonly PricePoint[]
  /** The newest confirmed close. */
  latest?: PricePoint
  /** A price received today (owner feed only). */
  current?: { price: number; label: string }
}
export type AutoPrice = { price: number; date: string; basis: string }

const maxGapDays = 10

export function autoPrice({ date, today, closes, latest, current }: PriceInput): AutoPrice | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today) return null
  if (date === today && current && current.price > 0) return { price: current.price, date, basis: current.label }
  let found: PricePoint | undefined
  for (const point of latest ? [...closes, latest] : closes) {
    if (point.close > 0 && point.date <= date && (!found || point.date >= found.date)) found = point
  }
  if (!found) return null
  // Today falls back to the last confirmed close whatever its age (its date is shown); a past date needs a nearby session.
  if (date !== today && Date.parse(date) - Date.parse(found.date) > maxGapDays * 86_400_000) return null
  return { price: found.close, date: found.date,
    basis: found.date === date ? '해당일 확정 종가' : date === today ? '최근 확정 종가' : '이전 거래일 확정 종가' }
}

type Rates = readonly { observationDate: string; rate: number }[]

/**
 * The KRW a practice buy dated `date` may spend without taking the cash below zero on that day or on any later one.
 * Null when a dollar trade has no reference rate, so the balance cannot be known. `without` leaves out the record being
 * edited only after the ledger was replayed, so the sales it supported still count.
 */
export function availableCash(transactions: readonly Transaction[], deposits: Deposits, rates: Rates, date: string, without?: string): number | null {
  const lowest = lowestBalance(buildHoldings(transactions).applied.filter(tx => tx.id !== without), deposits, rates, date)
  return lowest === null ? null : Math.max(0, lowest)
}

type Deposits = readonly { date: string; amount: number }[]

/** The lowest end-of-day cash from `date` on; below zero when the trades spend more than was there. */
function lowestBalance(applied: readonly Transaction[], deposits: Deposits, rates: Rates, date: string): number | null {
  const flows = new Map<string, number>()
  // A top-up can be spent from its own day on, never before.
  for (const deposit of deposits) flows.set(deposit.date, (flows.get(deposit.date) ?? 0) + deposit.amount)
  for (const tx of applied) {
    const amount = tx.side === 'buy' ? -(tx.quantity * tx.price + charges(tx)) : tx.quantity * tx.price - charges(tx)
    const rate = tx.currency === 'KRW' ? 1 : tx.fxRate ?? rateOn(rates, tx.date)
    if (rate === null) return null
    flows.set(tx.date, (flows.get(tx.date) ?? 0) + amount * rate)
  }
  let balance = 0
  let lowest: number | undefined
  for (const day of [...flows.keys()].sort()) {
    if (day > date) lowest = Math.min(lowest ?? balance, balance)
    balance += flows.get(day)!
    if (day >= date) lowest = Math.min(lowest ?? balance, balance)
  }
  return lowest ?? balance
}

/**
 * Why changing a recorded trade would be refused, judged on the whole ledger as it would be saved (as the server does);
 * null when it can be saved. `deposits` is given for the practice account only.
 */
export function editRefusal(transactions: readonly Transaction[], next: Transaction, deposits?: Deposits, rates: Rates = []): 'oversell' | 'invalid' | 'cash' | 'fx' | null {
  const previous = transactions.find(tx => tx.id === next.id)
  const sameShares = !!previous && holdingKey(previous) === holdingKey(next) && previous.side === next.side
    && previous.date === next.date && previous.quantity === next.quantity
  // A memo or a tag changes neither shares nor money, whatever state the rest of the ledger is in.
  if (sameShares && previous.price === next.price && charges(previous) === charges(next)) return null
  const candidate = transactions.map(tx => tx.id === next.id ? next : tx)
  if (!sameShares) {
    const known = new Set(buildHoldings(transactions).errors.map(error => error.id))
    const error = buildHoldings(candidate).errors.find(item => item.id === next.id || !known.has(item.id))
    if (error) return error.reason === 'oversell' ? 'oversell' : 'invalid'
  }
  if (!deposits) return null
  const lowest = lowestBalance(buildHoldings(candidate).applied, deposits, rates, '')
  return lowest === null ? 'fx' : lowest < -0.5 ? 'cash' : null
}

/** Why a practice buy of `amount` (in the stock's currency) cannot be recorded; null when the cash covers it. */
export function practiceBuyRefusal(amount: number, rate: number | null, cash: number | null) {
  if (cash === null || !rate) return '환율을 확인하지 못해 매수 가능 현금을 계산할 수 없습니다. 잠시 후 다시 시도해 주세요.'
  return amount * rate > cash + 0.5 ? '매수 가능 현금을 초과합니다.' : null
}

/** Shares that can be sold on `date` without making that sale or a later recorded one exceed the position. */
export function sellableQuantity(transactions: readonly Transaction[], stock: Pick<Transaction, 'market' | 'exchange' | 'symbol'>, date: string): number {
  const key = holdingKey(stock)
  const flows = new Map<string, number>()
  for (const tx of buildHoldings(transactions).applied) {
    if (holdingKey(tx) === key) flows.set(tx.date, (flows.get(tx.date) ?? 0) + (tx.side === 'buy' ? tx.quantity : -tx.quantity))
  }
  let held = 0
  let lowest: number | undefined
  for (const day of [...flows.keys()].sort()) {
    if (day > date) lowest = Math.min(lowest ?? held, held)
    held += flows.get(day)!
    if (day >= date) lowest = Math.min(lowest ?? held, held)
  }
  return Math.max(0, Math.round((lowest ?? held) * 1e8) / 1e8)
}

/** Records the new trade would turn invalid, including a later sale it leaves without enough shares. */
export function newLedgerErrors(transactions: readonly Transaction[], tx: Transaction) {
  const known = new Set(buildHoldings(transactions).errors.map(error => error.id))
  return buildHoldings([...transactions, tx]).errors.filter(error => !known.has(error.id))
}

/** Quick quantity for a share of the maximum: whole shares, except that "all" sells a fractional position exactly. */
export function quickQuantity(max: number, share: number): number {
  if (!(max > 0)) return 0
  if (share >= 1) return max
  return Number.isInteger(max) ? Math.floor(max * share) : Math.floor(max * share * 1e4) / 1e4
}
export const maxBuyQuantity = (cash: number, unitCost: number, fee = 0) =>
  unitCost > 0 ? Math.max(0, Math.floor((cash - fee) / unitCost + 1e-9)) : 0
