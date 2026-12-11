// Status 2026-12-11: dormant by decision. Yahoo intraday stays off and Finnhub is on hold, so no env enables it in
// production; owner live US prices come from the existing Toss socket (watchlist and stock detail) instead.
// Near-real-time US quotes for the extended trading day (ET 04:00–20:00, weekdays), on demand behind a short TTL cache.
// Opt-in: US_INTRADAY_QUOTES=1 enables the Yahoo Finance chart endpoint (the same source yfinance reads);
// FINNHUB_API_KEY, when set, is preferred for stocks/ETFs (Finnhub's free quote has no index symbols such as ^VIX).
// The confirmed daily close from the yfinance collector is never replaced: callers receive a separate `live` quote.
// Concurrent requests for a symbol share one fetch, at most `concurrency` fetches run at once, and a 429 pauses
// the provider for `cooldownMs` so a busy screen cannot run into the rate limit repeatedly.

const symbolPattern = /^\^?[A-Z][A-Z0-9]{0,9}(?:[-.][A-Z0-9]{1,5})?$/
const etParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit' })

/** ET session at `now`: premarket 04:00–09:30, regular 09:30–16:00, afterhours 16:00–20:00, otherwise closed (weekends closed). */
export function usIntradaySession(now) {
  const parts = Object.fromEntries(etParts.formatToParts(new Date(now)).map(part => [part.type, part.value]))
  const minutes = Number(parts.hour) * 60 + Number(parts.minute)
  const date = `${parts.year}-${parts.month}-${parts.day}`
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun') return { id: 'closed', date }
  const id = minutes >= 240 && minutes < 570 ? 'premarket' : minutes >= 570 && minutes < 960 ? 'regular' : minutes >= 960 && minutes < 1200 ? 'afterhours' : 'closed'
  return { id, date }
}

const finite = value => typeof value === 'number' && Number.isFinite(value)

export function configureUsIntraday({ env = process.env, fetchImpl = fetch, clock = Date.now } = {}) {
  const yahoo = env.US_INTRADAY_QUOTES === '1'
  const finnhubKey = env.FINNHUB_API_KEY?.trim() || null
  if (!yahoo && !finnhubKey) return undefined
  return createUsIntraday({ yahoo, finnhubKey, fetchImpl, clock })
}

export function createUsIntraday({ yahoo = true, finnhubKey = null, fetchImpl = fetch, clock = Date.now,
  regularTtlMs = 60_000, extendedTtlMs = 180_000, cooldownMs = 10 * 60_000, concurrency = 3, timeoutMs = 4000, maxAgeMs = 6 * 3_600_000 } = {}) {
  const cache = new Map() // symbol -> { expires, value }
  const pending = new Map()
  const queue = []
  let running = 0
  let pausedUntil = 0
  const state = { lastSuccessAt: null, lastErrorCode: null, requests: 0 }

  const slot = () => new Promise(resolve => {
    const start = () => { running++; resolve(() => { running--; queue.shift()?.() }) }
    if (running < concurrency) start(); else queue.push(start)
  })

  async function getJson(url) {
    const release = await slot()
    try {
      state.requests++
      const response = await fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; personal-dashboard)' }, signal: AbortSignal.timeout(timeoutMs) })
      if (response.status === 429) { pausedUntil = clock() + cooldownMs; state.lastErrorCode = 'rate-limited'; return null }
      if (!response.ok) { state.lastErrorCode = 'http-' + response.status; return null }
      return await response.json()
    } catch {
      state.lastErrorCode = 'provider-error'
      return null
    } finally { release() }
  }

  async function fromFinnhub(symbol) {
    const body = await getJson(`https://finnhub.io/api/v1/quote?${new URLSearchParams({ symbol, token: finnhubKey })}`)
    if (!body || !finite(body.c) || body.c <= 0 || !finite(body.pc) || body.pc <= 0 || !finite(body.t) || body.t <= 0) return null
    return { price: body.c, previousClose: body.pc, observedAt: new Date(body.t * 1000).toISOString(), source: 'Finnhub' }
  }

  async function fromYahoo(symbol) {
    const body = await getJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${new URLSearchParams({
      interval: '1m', range: '1d', includePrePost: 'true' })}`)
    const result = body?.chart?.result?.[0]
    const meta = result?.meta
    const previousClose = meta?.chartPreviousClose ?? meta?.previousClose
    if (!meta || !finite(previousClose) || previousClose <= 0) return null
    // The last 1-minute bar covers pre/after-market trades; regularMarketPrice alone stops at the regular close.
    const times = Array.isArray(result.timestamp) ? result.timestamp : []
    const closes = result.indicators?.quote?.[0]?.close ?? []
    for (let index = Math.min(times.length, closes.length) - 1; index >= 0; index--) {
      if (finite(closes[index]) && closes[index] > 0 && finite(times[index])) {
        return { price: closes[index], previousClose, observedAt: new Date((times[index] + 60) * 1000).toISOString(), source: 'Yahoo Finance' }
      }
    }
    return finite(meta.regularMarketPrice) && meta.regularMarketPrice > 0 && finite(meta.regularMarketTime)
      ? { price: meta.regularMarketPrice, previousClose, observedAt: new Date(meta.regularMarketTime * 1000).toISOString(), source: 'Yahoo Finance' } : null
  }

  async function load(symbol, session) {
    const raw = finnhubKey && !symbol.startsWith('^') ? await fromFinnhub(symbol) ?? (yahoo ? await fromYahoo(symbol) : null)
      : yahoo ? await fromYahoo(symbol) : null
    if (!raw || clock() - Date.parse(raw.observedAt) > maxAgeMs) return null
    state.lastSuccessAt = new Date(clock()).toISOString()
    const change = raw.price - raw.previousClose
    return { price: raw.price, change, changePercent: change / raw.previousClose * 100, previousClose: raw.previousClose,
      observedAt: raw.observedAt, session: session.id, source: raw.source, delayed: raw.source !== 'Finnhub' }
  }

  /** Live quote for one symbol during the extended trading day; null when closed, paused, unsupported or unavailable. */
  async function quote(symbol) {
    const session = usIntradaySession(clock())
    if (session.id === 'closed' || clock() < pausedUntil || typeof symbol !== 'string' || !symbolPattern.test(symbol)) return null
    const hit = cache.get(symbol)
    if (hit && hit.expires > clock()) return hit.value
    if (!pending.has(symbol)) {
      pending.set(symbol, load(symbol, session).then(value => {
        cache.set(symbol, { value, expires: clock() + (session.id === 'regular' ? regularTtlMs : extendedTtlMs) })
        if (cache.size > 400) cache.delete(cache.keys().next().value)
        return value
      }).finally(() => pending.delete(symbol)))
    }
    return pending.get(symbol)
  }

  return {
    quote,
    quotes: symbols => Promise.all(symbols.map(symbol => quote(symbol).catch(() => null))),
    session: () => usIntradaySession(clock()).id,
    status: () => ({ yahoo, finnhub: Boolean(finnhubKey), paused: clock() < pausedUntil, ...state }),
  }
}
