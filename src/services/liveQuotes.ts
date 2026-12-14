// The one poller for owner-only Toss last trades. Every screen registers the symbols it shows; the union is requested
// once, so a stock in the watchlist, the portfolio and the heatmap costs one subscription. Non-owners send nothing.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { FinanceApiError, getJson } from './apiFinanceService'
import { isMemberOwner, memberDataEpoch } from './memberTransport'
import { kstDate, type KrPreviousDay, type LastTrade } from './priceBasis'

const sample = import.meta.env.VITE_DATA_MODE === 'sample'
const TICK_MS = 10_000          // inside the server's 20 s watch lease
const REST_EVERY = 3            // the batched last prices are read every third tick (30 s)
const STREAM_LIMIT = 20
const BATCH = 50
const MAX_SYMBOLS = 200
const viewer = 'quotes-' + (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().slice(0, 30) : String(Math.random()).slice(2, 12))

type State = { trades: ReadonlyMap<string, LastTrade>; krPrevious: KrPreviousDay }
const empty: State = { trades: new Map(), krPrevious: null }
let state = empty
let epoch = memberDataEpoch()
const listeners = new Set<() => void>()
const wanted = new Map<symbol, string[]>()
let timer: ReturnType<typeof setTimeout> | undefined
let ticks = 0, failures = 0, calendarAt = 0, busy = false

const emit = (next: State) => { state = next; listeners.forEach(listener => listener()) }
const union = () => [...new Set([...wanted.values()].flat())].slice(0, MAX_SYMBOLS)

function merge(rows: (LastTrade & { symbol: string })[]) {
  let trades: Map<string, LastTrade> | undefined
  for (const row of rows) {
    if (!(row.price > 0) || !row.observedAt) continue
    const known = (trades ?? state.trades).get(row.symbol)
    // An older frame never replaces a newer one, whichever channel it came from.
    if (known && (Date.parse(row.observedAt) < Date.parse(known.observedAt) || row.observedAt === known.observedAt && row.price === known.price)) continue
    trades ??= new Map(state.trades)
    trades.set(row.symbol, { price: row.price, observedAt: row.observedAt })
  }
  if (trades) emit({ ...state, trades })
}

type Stream = { quotes?: { symbol: string; trade: { price: number; observedAt: string } | null }[] }
type Prices = { quotes?: { symbol: string; price: number; observedAt: string }[] }
async function poll() {
  const symbols = union()
  const read = (path: string) => getJson(path, false, undefined, 8_000)
  if (Date.now() - calendarAt > 600_000) {
    calendarAt = Date.now()
    const session = await read('/api/v1/toss/kr/indicators').then(value => (value as { session?: { date?: string; previousBusinessDay?: string } }).session, () => null)
    if (session?.date && session.previousBusinessDay) emit({ ...state, krPrevious: { date: session.date, previous: session.previousBusinessDay } })
  }
  // The socket first; where it is off or has no frame yet, the batched last prices fill in.
  await read(`/api/v1/toss/stream/latest?v=${viewer}&watch=${symbols.slice(0, STREAM_LIMIT).join(',')}`)
    .then(value => merge(((value as Stream).quotes ?? []).flatMap(row => row.trade ? [{ symbol: row.symbol, ...row.trade }] : [])),
      error => { if (!(error instanceof FinanceApiError && error.status === 404)) throw error })
  if (ticks % REST_EVERY === 0) {
    for (let start = 0; start < symbols.length; start += BATCH) {
      const value = await read('/api/v1/toss/quotes?symbols=' + encodeURIComponent(symbols.slice(start, start + BATCH).join(','))) as Prices
      merge(value.quotes ?? [])
    }
  }
}

async function tick() {
  timer = undefined
  if (busy || !wanted.size) return
  if (epoch !== memberDataEpoch()) { epoch = memberDataEpoch(); emit(empty); calendarAt = 0; ticks = 0 }
  busy = true
  let delay = TICK_MS
  if (document.visibilityState === 'visible' && (sample || isMemberOwner()) && union().length) {
    try { await poll(); failures = 0; ticks++ } catch (error) {
      // The last received prices stay; each row shows its own time.
      delay = Math.min(60_000, TICK_MS * 2 ** ++failures)
      if (error instanceof FinanceApiError && error.status === 429) delay = Math.max(delay, error.retryAfterMs)
      if (error instanceof FinanceApiError && (error.status === 401 || error.status === 403)) emit(empty)
    }
  } else ticks = 0
  busy = false
  if (wanted.size && !timer) timer = setTimeout(tick, delay)
}
const soon = () => { if (timer) clearTimeout(timer); ticks = 0; timer = setTimeout(tick, 150) }
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && wanted.size) soon() })

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

/** Latest Toss trades for the given symbols (empty for anyone but the owner). */
export function useLiveTrades(symbols: readonly string[]): State {
  const key = [...new Set(symbols)].filter(symbol => /^[A-Z0-9.-]{1,12}$/.test(symbol)).join(',')
  useEffect(() => {
    if (!key) return
    const id = Symbol('quotes')
    const before = union().join()
    wanted.set(id, key.split(','))
    if (union().join() !== before || !timer) soon()
    return () => { wanted.delete(id); if (!wanted.size && timer) { clearTimeout(timer); timer = undefined } }
  }, [key])
  const current = useSyncExternalStore(subscribe, () => state, () => empty)
  return useMemo(() => epoch === memberDataEpoch() ? current : empty, [current])
}

const clock = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
/** "토스 14:05", with the date when the price is not from today. */
export function liveLabel(observedAt: string) {
  const text = clock.format(new Date(observedAt))
  return '토스 ' + (kstDate(observedAt) === kstDate(Date.now()) ? text.slice(-5) : text)
}
