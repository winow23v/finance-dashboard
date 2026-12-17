import type { MarketDailyHistory } from '../types/marketDataProvider'
import { previousUsTradingDay } from './usSession.ts'

// Price-basis policy. Every price shown in the UI keeps its own basis; a basis is never silently replaced by another one.
//  - integrated-trade : latest Toss WebSocket trade (KRX+NXT, venue/session not identifiable from the frame)
//  - krx-close        : confirmed KRX regular-session close
//  - toss-daily       : confirmed Toss daily bar (adjusted series)
// Change rates are computed only against a reference close of a known trading date.

const kstParts = (at: number | string | Date) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at))
  const get = (type: string) => parts.find(part => part.type === type)!.value
  return { date: `${get('year')}-${get('month')}-${get('day')}`, minutes: Number(get('hour')) * 60 + Number(get('minute')) }
}
export const kstDate = (at: number | string | Date) => kstParts(at).date

// NXT after-market closes at 20:00 KST. A daily bar of "today" is treated as unconfirmed until then (with a 5 min margin).
const confirmedAfterMinutes = 20 * 60 + 5

export type ConfirmedDaily = { history: MarketDailyHistory; excludedUnconfirmed: string | null }
// Drops an in-progress daily bar. A bar dated before today (KST) is final; today's bar is final only after the session window.
export function confirmedTossHistory(history: MarketDailyHistory, now: number | Date = Date.now()): ConfirmedDaily {
  const last = history.bars.at(-1)
  if (!last) return { history, excludedUnconfirmed: null }
  const { date, minutes } = kstParts(now)
  const unconfirmed = last.tradingDate > date || (last.tradingDate === date && minutes < confirmedAfterMinutes)
  return unconfirmed ? { history: { ...history, bars: history.bars.slice(0, -1) }, excludedUnconfirmed: last.tradingDate } : { history, excludedUnconfirmed: null }
}

export type DailySelection = {
  provider: 'krx' | 'toss'
  history: MarketDailyHistory | null
  reason: string
  excludedUnconfirmed: string | null
}
// Toss replaces KRX as the single analysis series only when it has at least as many confirmed bars and is not older.
// Series are never blended: the result is exactly one provider's history.
export function selectDailyProvider({ krx, toss, now = Date.now() }: {
  krx: MarketDailyHistory | null | undefined; toss: MarketDailyHistory | null | undefined; now?: number | Date
}): DailySelection {
  const confirmed = toss ? confirmedTossHistory(toss, now) : null
  const candidate = confirmed?.history.bars.length ? confirmed : null
  if (!candidate) return { provider: 'krx', history: krx ?? null, reason: toss ? 'toss-no-confirmed-bars' : 'toss-unavailable', excludedUnconfirmed: confirmed?.excludedUnconfirmed ?? null }
  const tossLast = candidate.history.bars.at(-1)!.tradingDate
  const krxLast = krx?.bars.at(-1)?.tradingDate
  const longer = !krx || candidate.history.bars.length >= krx.bars.length
  const fresh = !krxLast || tossLast >= krxLast
  if (longer && fresh) return { provider: 'toss', history: candidate.history, reason: 'toss-longer-and-current', excludedUnconfirmed: candidate.excludedUnconfirmed }
  return { provider: 'krx', history: krx ?? null, reason: !longer ? 'toss-shorter-than-krx' : 'toss-older-than-krx', excludedUnconfirmed: candidate.excludedUnconfirmed }
}

// The WebSocket trade and the REST last trade are the same kind of observation: the one with the newer
// trade time wins. A value without a trade time never replaces one that has it.
export function newerTrade<T extends { observedAt: string | null }>(stream: T | null | undefined, rest: T | null | undefined): { trade: T; via: 'stream' | 'rest' } | null {
  const time = (value: T | null | undefined) => value?.observedAt ? Date.parse(value.observedAt) : -Infinity
  if (rest && (!stream || time(rest) > time(stream))) return { trade: rest, via: 'rest' }
  return stream ? { trade: stream, via: 'stream' } : null
}

// ---- One price per symbol for every screen ----
// A Toss last trade replaces the confirmed daily close only when it belongs to a later trading day. A close of the same
// day wins, so a late trade never moves that day's change rate. The rate is shown only when the confirmed close is the
// trading day right before the trade; otherwise the price is shown without a rate, never as 0%.
export type ConfirmedQuote = { price: number; change?: number | null; changePercent: number | null; tradingDate: string
  volume?: number | null; turnover?: number | null; delayed?: boolean }
// `confirmed` keeps the daily close the live price is shown against; the two never overwrite each other.
export type SelectedQuote = ConfirmedQuote & { live?: { observedAt: string }; confirmed?: ConfirmedQuote }
export type LastTrade = { price: number; observedAt: string }
export type KrPreviousDay = { date: string; previous: string } | null | undefined

const nyDate = (at: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at))
const weekday = (day: string) => new Date(day + 'T12:00:00Z').getUTCDay()
const previousWeekday = (day: string) => {
  let time = Date.parse(day + 'T12:00:00Z')
  do time -= 86_400_000
  while ([0, 6].includes(new Date(time).getUTCDay()))
  return new Date(time).toISOString().slice(0, 10)
}

export function selectQuote(market: 'KR' | 'US', confirmed: ConfirmedQuote | undefined, trade: LastTrade | null | undefined,
  krPrevious?: KrPreviousDay): SelectedQuote | undefined {
  if (!trade || !(trade.price > 0) || !Number.isFinite(Date.parse(trade.observedAt))) return confirmed
  const date = market === 'KR' ? kstDate(trade.observedAt) : nyDate(trade.observedAt)
  if ([0, 6].includes(weekday(date)) || confirmed && date <= confirmed.tradingDate) return confirmed
  // Without the exchange calendar the previous weekday is used: after a holiday that shows no rate rather than a wrong one.
  const expected = market === 'US' ? previousUsTradingDay(date) : krPrevious?.date === date ? krPrevious.previous : previousWeekday(date)
  const reference = confirmed && confirmed.tradingDate === expected && confirmed.price > 0 ? confirmed.price : null
  // A move past the Korean ±30% daily limit means the price basis changed (split, rights), not that the stock moved.
  const usable = reference !== null && !(market === 'KR' && Math.abs(trade.price / reference - 1) > 0.305)
  return { price: trade.price, tradingDate: date, live: { observedAt: trade.observedAt }, ...(confirmed && { confirmed }),
    change: usable ? Math.round((trade.price - reference) * 10000) / 10000 : null,
    changePercent: usable ? (trade.price / reference - 1) * 100 : null,
    // Today's volume is not the confirmed day's volume.
    volume: null, turnover: null }
}

/**
 * The basis line of a list of stocks, from the rows actually shown: how many carry a later Toss trade and of which day, and
 * how many still show the confirmed close. A delay of some other dataset (the index, today's KRX file) says nothing about them.
 */
export function displayedBasis(liveDates: readonly (string | null)[], closeDate: string, lastClosedDay: string): { label: string; kind: 'live' | 'mixed' | 'close' | 'previous' } {
  const live = liveDates.filter((date): date is string => !!date).sort()
  const short = (date: string) => date.slice(5)
  const close = `KRX ${short(closeDate)} ${closeDate < lastClosedDay ? '이전 정상 종가' : '확정 종가'}`
  if (!live.length) return { label: close, kind: closeDate < lastClosedDay ? 'previous' : 'close' }
  const days = live[0] === live.at(-1) ? short(live[0]!) : `${short(live[0]!)}~${short(live.at(-1)!)}`
  return live.length === liveDates.length ? { label: `토스 ${days} 최근 체결가 · 확정 종가 아님`, kind: 'live' }
    : { label: `부분 갱신 · 토스 ${days} 체결가 ${live.length}종목 + ${close} ${liveDates.length - live.length}종목`, kind: 'mixed' }
}

// ---- One holding's valuation price, while its requests are in any state ----
export type HoldingQuote = { price: number | null; change: number | null; date: string | null; delayed?: boolean; live?: string; source?: string }
/** loading: still waiting · ok: live trade or a fresh confirmed close · stale: an earlier good price · failed: nothing usable. */
export type HoldingQuoteStatus = 'loading' | 'ok' | 'stale' | 'failed'
/**
 * Order: a valid live trade, the confirmed close, the last good close held in memory, then unknown. A live trade does not
 * wait for the confirmed request. `undefined` = still loading with nothing to show. Cost is never used as a price.
 */
/** Which provider a US close came from, for the line under the price. */
export const closeSource = (source: string | undefined) => !source ? '' : /toss|토스/i.test(source) ? ' · 토스' : /yahoo|yfinance/i.test(source) ? ' · Yahoo' : ''

export function holdingQuote(market: 'KR' | 'US', input: {
  confirmed: HoldingQuote | undefined; cached: HoldingQuote | undefined; trade: LastTrade | null | undefined
  krPrevious?: KrPreviousDay; waited: boolean
}): { quote: HoldingQuote | undefined; status: HoldingQuoteStatus } {
  const usable = (value: HoldingQuote | undefined) => value?.price != null && value.date ? value : undefined
  const close = usable(input.confirmed) ?? usable(input.cached)
  const selected = selectQuote(market, close ? { price: close.price!, change: close.change, changePercent: null, tradingDate: close.date! } : undefined,
    input.trade, input.krPrevious)
  if (selected?.live) return { quote: { price: selected.price, change: selected.change ?? null, date: selected.tradingDate, live: selected.live.observedAt }, status: 'ok' }
  if (usable(input.confirmed)) return { quote: input.confirmed, status: input.confirmed!.delayed ? 'stale' : 'ok' }
  if (close && (input.confirmed || input.waited)) return { quote: { ...close, delayed: true }, status: 'stale' }
  if (input.confirmed || input.waited) return { quote: { price: null, change: null, date: null }, status: 'failed' }
  return { quote: undefined, status: 'loading' }
}
