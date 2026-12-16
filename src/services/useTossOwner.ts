import { useEffect, useState } from 'react'
import { FinanceApiError, getJson } from './apiFinanceService'
import { onMemberDataReset } from './requestCache'
import { isTrading, nextPollDelay } from './tossPolling'
import { buildTossHistory, type TossCandleResponse, type TossHistoryResult } from './tossHistory'

// Owner-only Toss hooks. A 401/403/404/503 (not the owner, API disabled) resolves to null and renders nothing.
// One in-flight request per symbol is shared by every consumer (analysis and the Toss panel) for 60 seconds.
const dailyCache = new Map<string, { at: number; promise: Promise<TossHistoryResult | null> }>()
onMemberDataReset(() => dailyCache.clear())
const dailyPath = (symbol: string, adjusted: boolean) => `/api/v1/toss/candles/${encodeURIComponent(symbol)}?interval=1d&adjusted=${adjusted}&count=800`

export function loadTossDaily(symbol: string): Promise<TossHistoryResult | null> {
  if (import.meta.env.VITE_DATA_MODE === 'sample') return Promise.resolve(null)
  const hit = dailyCache.get(symbol)
  if (hit && Date.now() - hit.at < 60_000) return hit.promise
  const promise = Promise.all([
    getJson(dailyPath(symbol, true), false, undefined, 25_000) as Promise<TossCandleResponse>,
    getJson(dailyPath(symbol, false), false, undefined, 25_000) as Promise<TossCandleResponse>,
  ]).then(([adjusted, raw]) => buildTossHistory(adjusted, raw), () => null)
  dailyCache.set(symbol, { at: Date.now(), promise })
  void promise.then(value => { if (!value) dailyCache.delete(symbol) })
  return promise
}

export function useTossDaily(symbol: string): { loaded: boolean; result: TossHistoryResult | null } {
  const [state, setState] = useState<{ symbol: string; result: TossHistoryResult | null }>()
  useEffect(() => {
    let active = true
    void loadTossDaily(symbol).then(result => { if (active) setState({ symbol, result }) })
    return () => { active = false }
  }, [symbol])
  return state?.symbol === symbol ? { loaded: true, result: state.result } : { loaded: false, result: null }
}

export type TossTrade = { price: number; volume: number | null; observedAt: string; currency: string | null; ageMs: number }
export type TossLiveQuote = { symbol: string; live: boolean; trade: TossTrade | null }
export type TossLive = { phase: string; resyncRequired: boolean; quotes: Map<string, TossLiveQuote> }
type LiveResponse = { stream: { phase: string; resyncRequired: boolean }; quotes: TossLiveQuote[] }
const device = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Math.random()).slice(2) + 'device0000' // memory only, not stored

// Polls the backend's single Toss socket. The backend caps watch at 20 symbols and focus at 5, so the request is trimmed here as well.
export function useTossLive(focus: readonly string[], watch: readonly string[] = [], intervalMs = 5_000): TossLive | null {
  const [live, setLive] = useState<TossLive | null>(null)
  const focusKey = focus.join(','), watchKey = watch.filter(symbol => !focus.includes(symbol)).slice(0, 20).join(',')
  useEffect(() => {
    if (import.meta.env.VITE_DATA_MODE === 'sample' || (!focusKey && !watchKey)) { setLive(null); return }
    const controller = new AbortController()
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let delay = intervalMs
    let busy = false
    let startedAt = 0
    let quiet = 0 // consecutive polls without a recent trade
    const tick = async () => {
      if (busy) return
      busy = true
      startedAt = Date.now()
      clearTimeout(timer)
      delay = intervalMs
      if (document.visibilityState === 'visible') {
        try {
          const query = `v=${device}${focusKey ? '&focus=' + focusKey.split(',').slice(0, 5).join(',') : ''}${watchKey ? '&watch=' + watchKey : ''}`
          const value = await getJson(`/api/v1/toss/stream/latest?${query}`, false, controller.signal, 8_000) as LiveResponse
          if (!stopped && value?.stream && Array.isArray(value.quotes)) {
            setLive({ phase: value.stream.phase, resyncRequired: value.stream.resyncRequired, quotes: new Map(value.quotes.map(quote => [quote.symbol, quote])) })
            quiet = isTrading(value.quotes) ? 0 : quiet + 1
            delay = nextPollDelay(intervalMs, value.quotes, quiet)
          } else delay = nextPollDelay(intervalMs, null, quiet)
        } catch (error) {
          delay = nextPollDelay(intervalMs, null, quiet)
          if (error instanceof FinanceApiError && error.status === 429) delay = Math.max(delay, error.retryAfterMs) // keep the last quotes, wait out the limit
          // A refusal drops the value. Any other failure keeps the last trade and its time, marked as not live.
          else if (!stopped) setLive(previous => !previous || error instanceof FinanceApiError && [401, 403, 404].includes(error.status) ? null
            : { ...previous, phase: 'reconnecting', quotes: new Map([...previous.quotes].map(([symbol, quote]) => [symbol, { ...quote, live: false }])) })
        }
      }
      busy = false
      // Counted from the start of this poll, so a slow answer (up to the 8 s timeout) cannot push the next poll past the 20 s lease.
      if (!stopped) timer = setTimeout(tick, Math.max(0, delay - (Date.now() - startedAt)))
    }
    // A hidden tab does not poll; coming back polls at once instead of waiting for the next timer.
    const resume = () => { if (!stopped && document.visibilityState === 'visible' && Date.now() - startedAt > 2_000) void tick() }
    document.addEventListener('visibilitychange', resume)
    void tick()
    return () => { stopped = true; clearTimeout(timer); controller.abort(); document.removeEventListener('visibilitychange', resume) }
  }, [focusKey, watchKey, intervalMs])
  return live && live.phase !== 'not-enabled' ? live : null
}

export type TossLastTrade = { price: number; observedAt: string | null; currency: string | null }
// REST last trade, so the price stays visible when the socket has no frame (after the close). Owner only:
// a refusal (401/403/404) drops the value and stops the polling; a temporary error is retried.
export function useTossLastTrade(symbol: string, intervalMs = 30_000): TossLastTrade | null {
  const [state, setState] = useState<{ symbol: string; trade: TossLastTrade | null }>()
  useEffect(() => {
    if (import.meta.env.VITE_DATA_MODE === 'sample' || !symbol) return
    const controller = new AbortController()
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      if (document.visibilityState === 'visible') {
        try {
          const value = await getJson(`/api/v1/toss/quotes?symbols=${encodeURIComponent(symbol)}`, false, controller.signal, 8_000) as { quotes?: (TossLastTrade & { symbol: string })[] }
          const trade = value.quotes?.find(row => row.symbol === symbol && typeof row.price === 'number' && row.price > 0) ?? null
          if (!stopped) setState({ symbol, trade })
        } catch (error) {
          if (error instanceof FinanceApiError && [401, 403, 404].includes(error.status)) {
            if (!stopped) setState(undefined)
            return
          }
          if (error instanceof FinanceApiError && error.status === 429 && !stopped) { timer = setTimeout(tick, Math.max(intervalMs, error.retryAfterMs)); return }
        }
      }
      if (!stopped) timer = setTimeout(tick, intervalMs)
    }
    void tick()
    return () => { stopped = true; clearTimeout(timer); controller.abort() }
  }, [symbol, intervalMs])
  return state?.symbol === symbol ? state.trade : null
}
