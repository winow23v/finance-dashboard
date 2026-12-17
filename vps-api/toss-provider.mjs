// Toss Securities Open API adapter (read-only market data). Personal-use, owner-only; disabled unless
// TOSS_API_ENABLED=1 and credentials are configured on the API server. Verified against openapi.json 1.2.32.
// - OAuth2 client credentials; one valid token per client, so issuance is single-flight.
// - Only an allowlist of GET market-data paths is callable. No account, order or conditional-order path exists here.
// - Secrets, tokens and response bodies are never logged or placed in error messages.
import { createKrxCalendar } from './krx-calendar-provider.mjs'
import { ProviderError } from './public-provider.mjs'

const baseUrl = 'https://openapi.tossinvest.com'
const symbolPattern = /^[A-Za-z0-9.-]{1,16}$/

// Rate Limits Group -> requests per second (official table). We run at ~70% of the limit.
const groups = {
  AUTH: 5, STOCK: 5, STOCK_ALL: 1, STOCK_TRADING_TREND: 10, MARKET_INFO: 3, MARKET_DATA: 15, MARKET_DATA_CHART: 20,
  RANKING: 5, MARKET_INDICATOR_PRICE: 10, MARKET_INDICATOR: 10, MARKET_INDICATOR_CHART: 5, SECTOR: 5, SECTOR_RANKING: 5,
}
// The complete read-only allowlist. Anything else is rejected before a request is built.
const allowlist = [
  [/^\/api\/v1\/prices$/, 'MARKET_DATA'],
  [/^\/api\/v1\/candles$/, 'MARKET_DATA_CHART'],
  [/^\/api\/v1\/stocks$/, 'STOCK'],
  [/^\/api\/v1\/stocks\/all$/, 'STOCK_ALL'],
  [/^\/api\/v1\/stocks\/[A-Za-z0-9.-]{1,16}\/(?:investor-trading|program-trades|short-selling|credit-trades|securities-lending)$/, 'STOCK_TRADING_TREND'],
  [/^\/api\/v1\/exchange-rate$/, 'MARKET_INFO'],
  [/^\/api\/v1\/market-calendar\/(?:KR|US)$/, 'MARKET_INFO'],
  [/^\/api\/v1\/rankings$/, 'RANKING'],
  [/^\/api\/v1\/market-indicators\/prices$/, 'MARKET_INDICATOR_PRICE'],
  [/^\/api\/v1\/market-indicators\/[A-Z0-9_]{1,16}\/candles$/, 'MARKET_INDICATOR_CHART'],
  [/^\/api\/v1\/market-indicators\/[A-Z0-9_]{1,16}\/investor-trading$/, 'MARKET_INDICATOR'],
  [/^\/api\/v1\/sectors$/, 'SECTOR'],
  [/^\/api\/v1\/sectors\/rankings$/, 'SECTOR_RANKING'],
  [/^\/api\/v1\/sectors\/[0-9]{1,10}\/(?:stocks|etfs)$/, 'SECTOR'],
]
export const tossEndpointAllowed = path => allowlist.some(([pattern]) => pattern.test(path))
const groupFor = path => allowlist.find(([pattern]) => pattern.test(path))?.[1]

const krx = createKrxCalendar()
const number = value => {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}
// Official ratio fields are decimal fractions (0.0179 = 1.79%); every `*Percent`/`*Rate` we expose is already in percent.
const percent = value => { const n = number(value); return n === null ? null : Math.round(n * 1e8) / 1e6 }
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null
// KST calendar date of an instant, whatever offset the provider wrote (`...+09:00` or `...Z`).
export const kstDay = value => {
  const time = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(time) ? new Date(time + 9 * 3_600_000).toISOString().slice(0, 10) : null
}
const round = (value, digits) => value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits
const indicatorPattern = /^(?:KOSPI|KOSDAQ|KR_BOND_(?:2|3|5|10|20|30)Y)$/
const bondIndicator = symbol => symbol.startsWith('KR_BOND_')

export function tossConfig(env = process.env) {
  const enabled = env.TOSS_API_ENABLED === '1'
  const clientId = env.TOSS_CLIENT_ID?.trim()
  const clientSecret = env.TOSS_CLIENT_SECRET?.trim()
  const timeoutMs = Math.min(Math.max(Number(env.TOSS_REQUEST_TIMEOUT_MS) || 8000, 1000), 30_000)
  // Optional scale-down of the built-in limits, e.g. TOSS_RATE_LIMIT=0.5. Never above the official limits.
  const scale = Math.min(Math.max(Number(env.TOSS_RATE_LIMIT) || 0.7, 0.1), 1)
  return { enabled, configured: Boolean(clientId && clientSecret), clientId, clientSecret, timeoutMs, scale }
}

export function createTossProvider({
  clientId, clientSecret, enabled = true, fetchImpl = fetch, clock = Date.now, timeoutMs = 8000, scale = 0.7,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const configured = Boolean(clientId && clientSecret)
  const state = { token: null, expiresAt: 0, pendingToken: null, authOk: null, lastSuccess: null, lastError: null, lastResponseMs: null,
    rateLimit: new Map(), failures: 0, openUntil: 0, requests: 0 }
  let stream = { state: 'not-enabled', subscriptions: 0 }
  const nextSlot = new Map()
  const cache = new Map()
  const inflight = new Map()

  const fail = (status, code) => { throw new ProviderError(status, code) }
  const ready = () => {
    if (!enabled) fail(503, 'TOSS_DISABLED')
    if (!configured) fail(503, 'TOSS_NOT_CONFIGURED')
  }

  async function pace(group) {
    const gap = Math.ceil(1000 / Math.max(groups[group] * scale, 0.5))
    const now = clock()
    const slot = Math.max(nextSlot.get(group) ?? 0, now)
    nextSlot.set(group, slot + gap)
    if (slot > now) await sleep(slot - now)
  }

  async function issueToken() {
    await pace('AUTH')
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret })
    let response
    try {
      response = await fetchImpl(baseUrl + '/oauth2/token', { method: 'POST', body, redirect: 'error',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) })
    } catch { state.authOk = false; state.lastError = 'TOSS_CONNECTION_ERROR'; fail(503, 'TOSS_CONNECTION_ERROR') }
    if (!response.ok) {
      state.authOk = false
      const code = response.status === 403 ? 'TOSS_FORBIDDEN' : response.status === 429 ? 'TOSS_RATE_LIMITED' : response.status >= 500 ? 'TOSS_UNAVAILABLE' : 'TOSS_AUTH_FAILED'
      state.lastError = code
      fail(503, code)
    }
    const data = await response.json().catch(() => null)
    if (typeof data?.access_token !== 'string' || !(Number(data.expires_in) > 0)) { state.authOk = false; state.lastError = 'TOSS_INVALID_RESPONSE'; fail(503, 'TOSS_INVALID_RESPONSE') }
    state.token = data.access_token
    // Refresh one minute early so a request never starts with a nearly expired token.
    state.expiresAt = clock() + Number(data.expires_in) * 1000 - 60_000
    state.authOk = true
    return state.token
  }

  // Single-flight: concurrent callers share one issuance (a new token invalidates the previous one).
  function token(force = false) {
    if (!force && state.token && clock() < state.expiresAt) return Promise.resolve(state.token)
    state.pendingToken ??= issueToken().finally(() => { state.pendingToken = null })
    return state.pendingToken
  }

  // `background`: a batch read. It never counts toward (or resets) the shared circuit breaker and does not retry a 429,
  // so its failures cannot take quotes away from order fills.
  async function request(path, query = {}, attempt = 0, refreshed = false, background = false) {
    ready()
    const group = groupFor(path)
    if (!group) fail(500, 'TOSS_ENDPOINT_NOT_ALLOWED')
    if (clock() < state.openUntil) fail(503, 'TOSS_CIRCUIT_OPEN')
    const blockedUntil = state.rateLimit.get(group)?.blockedUntil ?? 0
    if (blockedUntil > clock()) await sleep(blockedUntil - clock())
    const accessToken = await token()
    await pace(group)
    const url = new URL(baseUrl + path)
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
    const started = clock()
    state.requests++
    let response
    try {
      response = await fetchImpl(url, { redirect: 'error', headers: { authorization: 'Bearer ' + accessToken, accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) })
    } catch {
      return failure('TOSS_CONNECTION_ERROR', 503, !background)
    }
    state.lastResponseMs = clock() - started
    state.rateLimit.set(group, { limit: number(response.headers.get('x-ratelimit-limit')), remaining: number(response.headers.get('x-ratelimit-remaining')), blockedUntil: 0 })
    if (response.status === 401 && !refreshed) { state.token = null; await token(true); return request(path, query, attempt, true, background) }
    if (response.status === 401) return failure('TOSS_AUTH_FAILED', 503, false)
    if (response.status === 403) return failure('TOSS_FORBIDDEN', 503, false) // typically an unregistered egress IP
    if (response.status === 429) {
      const retry = Math.min(Math.max(number(response.headers.get('retry-after')) ?? 2 ** attempt, 1), 30)
      state.rateLimit.get(group).blockedUntil = clock() + retry * 1000
      if (attempt < 2 && !background) { await sleep(retry * 1000 + Math.floor(Math.random() * 250)); return request(path, query, attempt + 1, refreshed) }
      return failure('TOSS_RATE_LIMITED', 503, false)
    }
    if (response.status >= 500) return failure('TOSS_UNAVAILABLE', 503, !background)
    if (!response.ok) { await response.text().catch(() => ''); return failure('TOSS_BAD_REQUEST', response.status === 404 ? 404 : 400, false) }
    const data = await response.json().catch(() => null)
    if (!data || typeof data !== 'object' || !('result' in data)) return failure('TOSS_INVALID_RESPONSE', 503, !background)
    if (!background) state.failures = 0
    state.lastSuccess = new Date(clock()).toISOString()
    state.lastError = null
    return data.result
  }
  function failure(code, status, countTowardCircuit = true) {
    state.lastError = code
    if (countTowardCircuit && ++state.failures >= 5) state.openUntil = clock() + 30_000
    fail(status, code)
  }

  // Short TTL cache + in-flight de-duplication.
  function cached(key, ttl, load) {
    const hit = cache.get(key)
    if (hit && hit.expires > clock()) return Promise.resolve(hit.value)
    if (inflight.has(key)) return inflight.get(key)
    const promise = load().then(value => { cache.set(key, { value, expires: clock() + ttl }); if (cache.size > 500) cache.delete(cache.keys().next().value); return value })
      .finally(() => inflight.delete(key))
    inflight.set(key, promise)
    return promise
  }
  // Optional lookups (previous close, calendar) that failed are not retried for 2 minutes.
  const MISS_TTL_MS = 120_000
  const candleMisses = new Map()
  let calendarMiss = null
  const checkSymbol = symbol => { if (!symbolPattern.test(symbol ?? '')) fail(400, 'TOSS_INVALID_SYMBOL'); return symbol.toUpperCase() }
  // US share classes: the app writes BRK-B, Toss lists BRK.B. Answers keep the spelling the caller asked with.
  const providerSymbol = symbol => /^[A-Z]{1,6}-[A-Z]{1,2}$/.test(symbol) ? symbol.replace('-', '.') : symbol

  const api = {
    get enabled() { return enabled },
    get configured() { return configured },
    // Internal use by the WebSocket manager only; never serialised into an HTTP response.
    async accessToken() { ready(); return token() },
    async refreshToken() { ready(); state.token = null; return token(true) },
    setStreamStatus(value) { stream = value },
    status() {
      const rate = Object.fromEntries([...state.rateLimit].map(([group, value]) => [group, { limit: value.limit, remaining: value.remaining }]))
      return {
        enabled, configured, readOnly: true,
        auth: !enabled || !configured ? 'not-configured' : state.authOk === null ? 'unknown' : state.authOk ? 'ok' : 'failed',
        rest: !enabled || !configured ? 'disabled' : state.lastError && !state.lastSuccess ? 'error' : state.lastSuccess ? (state.lastError ? 'degraded' : 'ok') : 'idle',
        websocket: stream.state, subscriptions: stream.subscriptions, stream,
        lastSuccessAt: state.lastSuccess, lastErrorCode: state.lastError, responseMs: state.lastResponseMs, rateLimit: rate,
        circuitOpen: clock() < state.openUntil, requests: state.requests,
        features: ['quotes', ...(stream.state === 'not-enabled' ? [] : ['realtime-trade', 'realtime-orderbook']), 'candles-1m-1d', 'investor-trading-kr', 'short-selling-kr', 'credit-trades-kr', 'securities-lending-kr',
          'market-indicators-kr', 'sectors', 'rankings', 'market-calendar'],
      }
    },

    // ---- Market data ----
    async quotes(symbols) {
      const list = [...new Set(symbols.map(checkSymbol))]
      if (!list.length || list.length > 200) fail(400, 'TOSS_INVALID_SYMBOL')
      const asked = new Map(list.map(symbol => [providerSymbol(symbol), symbol]))
      const rows = await cached('q:' + list.join(), 3000, () => request('/api/v1/prices', { symbols: [...asked.keys()].join(',') }))
      return rows.map(row => ({ symbol: asked.get(row.symbol) ?? row.symbol, price: number(row.lastPrice), currency: row.currency ?? null, observedAt: iso(row.timestamp), kind: 'last-trade' }))
    },

    // Candles newest-first from the API, paginated by nextBefore; returned oldest-first, de-duplicated.
    // `background` pages also bypass the short TTL cache: a batch would evict the quotes and candles other callers use.
    async candles(symbol, { interval = '1d', adjusted = false, count = 200, before: from, background = false } = {}) {
      const code = checkSymbol(symbol)
      if (!['1m', '1d'].includes(interval)) fail(400, 'TOSS_UNSUPPORTED_INTERVAL')
      const want = Math.min(Math.max(Math.trunc(count) || 200, 1), 1000)
      const seen = new Map()
      // `from`: only bars before this instant (ISO); lets a late caller reach a past window instead of the newest bars.
      if (from !== undefined && !(typeof from === 'string' && Number.isFinite(Date.parse(from)))) fail(400, 'TOSS_INVALID_SYMBOL')
      let before = from
      for (let page = 0; page < 6 && seen.size < want; page++) {
        const load = () => request('/api/v1/candles', { symbol: providerSymbol(code), interval, adjusted, count: Math.min(200, want - seen.size + (seen.size ? 1 : 0)), before }, 0, false, background)
        const result = await (background ? load() : cached(`c:${code}:${interval}:${adjusted}:${before ?? ''}`, interval === '1d' ? 60_000 : 5000, load))
        for (const bar of result.candles ?? []) {
          // 1m timestamps are the bar END (window [t-1m, t)); expose the bar START. 1d timestamps are the exchange-local trading date at midnight.
          const stamp = iso(bar.timestamp); const close = number(bar.closePrice)
          if (!stamp || close === null) continue
          const time = interval === '1m' ? new Date(Date.parse(stamp) - 60_000).toISOString() : stamp
          if (seen.has(time)) continue
          seen.set(time, { time, tradingDate: interval === '1d' ? day(bar.timestamp) : undefined, open: number(bar.openPrice), high: number(bar.highPrice), low: number(bar.lowPrice), close, volume: number(bar.volume), currency: bar.currency ?? null })
        }
        if (!result.nextBefore || !(result.candles?.length)) break
        before = result.nextBefore
      }
      const bars = [...seen.values()].sort((a, b) => a.time.localeCompare(b.time)).slice(-want)
      return { symbol: code, interval, adjusted, bars, complete: bars.length >= want, source: 'Toss Securities Open API' }
    },

    // ---- KR-only trading trends (shares/KRW as documented per endpoint) ----
    async investorTrading(symbol, { count = 60 } = {}) {
      const code = checkSymbol(symbol)
      const result = await cached(`it:${code}:${count}`, 60_000, () => request(`/api/v1/stocks/${code}/investor-trading`, { count: Math.min(count, 100) }))
      const net = value => number(value?.netBuyVolume)
      return (result.records ?? []).map(record => ({
        tradingDate: day(record.date), updatedAt: iso(record.updatedAt),
        // A same-day record has no individual / other-corporation figures: provisional until the evening update.
        status: record.individual == null ? 'provisional' : 'confirmed',
        foreign: net(record.foreigner), institution: net(record.institution), individual: net(record.individual), otherCorporation: net(record.otherCorporation),
        foreignerHoldingPercent: percent(record.foreignerHolding?.holdingRate ?? record.foreignerHolding?.ratio),
      })).filter(row => row.tradingDate).sort((a, b) => a.tradingDate.localeCompare(b.tradingDate))
    },
    async shortSelling(symbol, { count = 60 } = {}) {
      const code = checkSymbol(symbol)
      const result = await cached(`ss:${code}:${count}`, 300_000, () => request(`/api/v1/stocks/${code}/short-selling`, { count: Math.min(count, 100) }))
      return (result.records ?? []).map(record => ({
        tradingDate: day(record.date), updatedAt: iso(record.updatedAt), volume: number(record.shortSellingVolume), amount: number(record.shortSellingAmount),
        volumeRate: percent(record.shortSellingVolumeRate), amountRate: percent(record.shortSellingAmountRate),
      })).filter(row => row.tradingDate).sort((a, b) => a.tradingDate.localeCompare(b.tradingDate))
    },
    async creditTrades(symbol, { count = 60 } = {}) {
      const code = checkSymbol(symbol)
      const result = await cached(`ct:${code}:${count}`, 300_000, () => request(`/api/v1/stocks/${code}/credit-trades`, { count: Math.min(count, 100) }))
      const detail = value => value ? { newQuantity: number(value.newQuantity), returnQuantity: number(value.returnQuantity), balanceQuantity: number(value.balanceQuantity),
        balanceRate: percent(value.balanceRate), tradingRate: percent(value.tradingRate) } : null
      return (result.records ?? []).map(record => ({ tradingDate: day(record.date), updatedAt: iso(record.updatedAt), marginLoan: detail(record.marginLoan), stockLoan: detail(record.stockLoan) }))
        .filter(row => row.tradingDate).sort((a, b) => a.tradingDate.localeCompare(b.tradingDate))
    },
    async securitiesLending(symbol, { count = 60 } = {}) {
      const code = checkSymbol(symbol)
      const result = await cached(`sl:${code}:${count}`, 300_000, () => request(`/api/v1/stocks/${code}/securities-lending`, { count: Math.min(count, 100) }))
      return (result.records ?? []).map(record => ({ tradingDate: day(record.date), updatedAt: iso(record.updatedAt), executionQuantity: number(record.executionQuantity),
        repaymentQuantity: number(record.repaymentQuantity), balanceQuantity: number(record.balanceQuantity), balanceAmount: number(record.balanceAmount) }))
        .filter(row => row.tradingDate).sort((a, b) => a.tradingDate.localeCompare(b.tradingDate))
    },

    // ---- Market indicators (KOSPI, KOSDAQ and KR government bonds only) ----
    // Indicator candles: `timestamp` is the bar START (stock 1m candles carry the bar end; do not shift these).
    async indicatorCandles(symbol, { interval = '1d', count = 100 } = {}) {
      if (!indicatorPattern.test(symbol ?? '')) fail(400, 'TOSS_UNSUPPORTED_SYMBOL')
      if (!['1m', '1d'].includes(interval) || (interval === '1m' && bondIndicator(symbol))) fail(400, 'TOSS_UNSUPPORTED_INTERVAL')
      const want = Math.min(Math.max(Math.trunc(count) || 100, 1), 400)
      const seen = new Map()
      let before
      for (let page = 0; page < 3 && seen.size < want; page++) {
        const result = await cached(`mic:${symbol}:${interval}:${want}:${before ?? ''}`, interval === '1d' ? 600_000 : 60_000,
          () => request(`/api/v1/market-indicators/${symbol}/candles`, { interval, count: Math.min(200, want - seen.size + (seen.size ? 1 : 0)), before }))
        for (const bar of result.candles ?? []) {
          const time = iso(bar.timestamp); const close = number(bar.closePrice)
          if (!time || close === null || seen.has(time)) continue
          seen.set(time, { time, tradingDate: kstDay(bar.timestamp), open: number(bar.openPrice), high: number(bar.highPrice), low: number(bar.lowPrice), close, volume: number(bar.volume) })
        }
        if (!result.nextBefore || !(result.candles?.length)) break
        before = result.nextBefore
      }
      const bars = [...seen.values()].sort((a, b) => a.time.localeCompare(b.time)).slice(-want)
      return { symbol, interval, bars, complete: bars.length >= want, source: 'Toss Securities Open API' }
    },
    // Current value plus the change against the previous trading day's close from the SAME provider's daily bars.
    // `previous` = the last daily bar whose KST date is before the KST date of the current value's timestamp, so the
    // figure stays right before the open and after the close. If that bar is missing the change is null, never guessed.
    async indicators(symbols = ['KOSPI', 'KOSDAQ']) {
      const list = symbols.map(String)
      if (!list.every(symbol => indicatorPattern.test(symbol))) fail(400, 'TOSS_UNSUPPORTED_SYMBOL')
      const rows = await cached('mi:' + list.join(), 5000, () => request('/api/v1/market-indicators/prices', { symbols: list.join(',') }))
      return Promise.all(rows.map(async row => {
        let value = number(row.lastPrice), observedAt = iso(row.timestamp), tradingDate = kstDay(row.timestamp)
        const bond = bondIndicator(String(row.symbol))
        let previous = null, changeError = null
        // `timestamp` is optional in the official schema (null = not provided). Without it an index value has no trading day,
        // so the newest 1-minute bar supplies value, time and day together. If that fails the day stays unknown.
        const minuteKey = 'minute:' + row.symbol
        if (value !== null && !tradingDate && !bond && indicatorPattern.test(String(row.symbol)) && !(candleMisses.get(minuteKey)?.until > clock())) {
          try {
            const last = (await api.indicatorCandles(row.symbol, { interval: '1m', count: 2 })).bars.at(-1)
            if (last) { value = last.close; observedAt = last.time; tradingDate = last.tradingDate }
            else candleMisses.set(minuteKey, { until: clock() + MISS_TTL_MS })
          } catch {
            candleMisses.set(minuteKey, { until: clock() + MISS_TTL_MS })
          }
        }
        const miss = candleMisses.get(row.symbol)
        if (miss && miss.until > clock()) changeError = miss.code
        else if (value !== null && tradingDate && indicatorPattern.test(String(row.symbol))) {
          try {
            const { bars } = await api.indicatorCandles(row.symbol, { interval: '1d', count: 5 })
            previous = bars.filter(bar => bar.tradingDate && bar.tradingDate < tradingDate).at(-1) ?? null
            if (!previous) changeError = 'TOSS_PREVIOUS_CLOSE_MISSING'
          } catch (error) {
            // A failed daily-bar call is not retried on every 30 s poll: the value is still shown, the change waits.
            changeError = error?.code ?? 'TOSS_INVALID_RESPONSE'
            candleMisses.set(row.symbol, { until: clock() + MISS_TTL_MS, code: changeError })
          }
        }
        const change = previous ? round(value - previous.close, bond ? 3 : 2) : null
        return { symbol: row.symbol, value, observedAt, tradingDate, unit: bond ? 'percent' : 'point',
          previousClose: previous?.close ?? null, previousTradingDate: previous?.tradingDate ?? null, change,
          // A yield's change is shown in percentage points only; a percent change of a percent is not meaningful.
          changePercent: previous && !bond && previous.close !== 0 ? round((value - previous.close) / previous.close * 100, 2) : null,
          changeError }
      }))
    },
    // KR trading hours (KRX+NXT integrated, KST) from the Toss calendar; phase is evaluated at `now`.
    async krSession(now = clock()) {
      if (calendarMiss && calendarMiss.until > clock()) fail(503, calendarMiss.code)
      let calendar
      try { calendar = await api.calendar('KR') } catch (error) {
        calendarMiss = { until: clock() + MISS_TTL_MS, code: error?.code ?? 'TOSS_INVALID_RESPONSE' }
        throw error
      }
      const today = calendar?.today ?? null
      const regular = today?.integrated?.regularMarket ?? null
      const pre = today?.integrated?.preMarket ?? null
      const after = today?.integrated?.afterMarket ?? null
      const inside = session => session && Date.parse(session.startTime) <= now && now < Date.parse(session.endTime)
      const date = typeof today?.date === 'string' ? today.date : null
      const todayKst = kstDay(new Date(now).toISOString())
      // A weekend or exchange holiday stays one even when the provider's calendar names another day as "today".
      const phase = !date || date !== todayKst ? (krx.closed(todayKst) ? 'holiday' : 'unknown')
        : !today.integrated ? 'holiday' : inside(regular) ? 'regular' : inside(pre) ? 'pre' : inside(after) ? 'after'
          : regular && now < Date.parse(regular.startTime) ? 'before-open' : 'closed'
      return { date, phase, regularStart: iso(regular?.startTime), regularEnd: iso(regular?.endTime),
        nextBusinessDay: typeof calendar?.nextBusinessDay?.date === 'string' ? calendar.nextBusinessDay.date : null,
        previousBusinessDay: typeof calendar?.previousBusinessDay?.date === 'string' ? calendar.previousBusinessDay.date : null }
    },

    // Market-wide investor trading amounts (KRW) for KOSPI / KOSDAQ. Latest record may be provisional.
    async marketInvestorTrading(symbol) {
      if (!['KOSPI', 'KOSDAQ'].includes(symbol)) fail(400, 'TOSS_UNSUPPORTED_SYMBOL')
      const result = await cached('mit:' + symbol, 60_000, () => request(`/api/v1/market-indicators/${symbol}/investor-trading`, { interval: '1d', count: 1 }))
      const record = result.records?.[0]
      if (!record) return null
      // A missing buy or sell amount makes the net figure unknown (null), not zero.
      const net = value => { const buy = number(value?.buyAmount), sell = number(value?.sellAmount); return buy === null || sell === null ? null : buy - sell }
      const tradingDate = day(record.date)
      // Same-day records may still change until the market closes (Toss docs); the caller labels them provisional.
      return { tradingDate, updatedAt: iso(record.updatedAt), sameDay: tradingDate !== null && tradingDate === kstDay(new Date(clock()).toISOString()),
        foreign: net(record.foreigner), institution: net(record.institution),
        individual: net(record.individual), otherCorporation: net(record.otherCorporation) }
    },

    // ---- Toss-classified sectors (not official industry indices) ----
    async sectorRankings({ market = 'KR', duration = '1d', type = 'TOP_GAINERS' } = {}) {
      const result = await cached(`sr:${market}:${duration}:${type}`, 60_000, () => request('/api/v1/sectors/rankings', { type, marketCountry: market, duration }))
      return (result.rankings ?? []).map(row => ({ rank: row.rank, sectorId: String(row.sectorId), name: row.name, changePercent: percent(row.changeRate),
        // Official docs: amounts are KRW-converted values even for US sectors.
        tradingAmount: number(row.tradingAmount), marketCapitalization: number(row.marketCapitalization), currency: row.currency ?? null, convertedToKrw: market === 'US' }))
    },
    // Stocks Toss files under one sector, largest turnover first. `sectorId` is digits only (also enforced by the path allowlist).
    async sectorStocks(sectorId, { market = 'KR', limit = 12 } = {}) {
      const result = await cached(`ss:${market}:${sectorId}`, 60_000, () => request(`/api/v1/sectors/${sectorId}/stocks`, { marketCountry: market }))
      return (result.stocks ?? []).map(row => ({ symbol: String(row.symbol), name: row.name,
        tradingAmount: number(row.tradingAmount), marketCapitalization: number(row.marketCapitalization) }))
        .sort((a, b) => (b.tradingAmount ?? -1) - (a.tradingAmount ?? -1)).slice(0, limit)
    },
    async rankings({ market = 'KR', duration = 'realtime', type = 'MARKET_TRADING_AMOUNT', count = 20, background = false } = {}) {
      const load = () => request('/api/v1/rankings', { type, marketCountry: market, duration, count: Math.min(count, 100) }, 0, false, background)
      const result = await (background ? load() : cached(`rk:${market}:${duration}:${type}:${count}`, 15_000, load))
      return { rankedAt: iso(result.rankedAt), rankings: (result.rankings ?? []).map(row => ({ rank: row.rank, symbol: row.symbol, currency: row.currency ?? null,
        price: number(row.price?.lastPrice ?? row.price?.price), changePercent: percent(row.price?.changeRate), tradingVolume: number(row.tradingVolume), tradingAmount: number(row.tradingAmount) })) }
    },
    // Listed symbols of one exchange and the stock info of up to 200 symbols. Both bypass the short TTL cache: a whole
    // exchange list would evict quotes and candles from it. The caller (us-master-provider) keeps its own store.
    async listedStocks(market) {
      if (!['NASDAQ', 'NYSE', 'AMEX', 'US_ETC'].includes(market)) fail(400, 'TOSS_INVALID_MARKET')
      return request('/api/v1/stocks/all', { market }, 0, false, true)
    },
    async stockInfos(symbols) {
      const list = [...new Set(symbols.map(checkSymbol))]
      if (!list.length || list.length > 200) fail(400, 'TOSS_INVALID_SYMBOL')
      return request('/api/v1/stocks', { symbols: list.join(',') }, 0, false, true)
    },
    // Names for symbols the KRX listing cache does not know (new listings, ETN/ETF, warrants). GET /api/v1/stocks
    // (StockInfo: name = Korean name, market, securityType). Cached per symbol for 6 h; a failure returns what is known.
    async stockNames(symbols) {
      const list = [...new Set(symbols.map(checkSymbol))].slice(0, 200)
      const names = new Map()
      const missing = []
      for (const symbol of list) {
        const hit = cache.get('sn:' + symbol)
        if (hit && hit.expires > clock()) { if (hit.value) names.set(symbol, hit.value) } else missing.push(symbol)
      }
      if (!missing.length) return names
      const rows = await cached('sni:' + missing.join(), 60_000, () => request('/api/v1/stocks', { symbols: missing.join(',') })).catch(() => null)
      if (!Array.isArray(rows)) return names
      for (const row of rows) {
        if (typeof row?.symbol !== 'string' || typeof row.name !== 'string' || !row.name.trim()) continue
        const value = { name: row.name.trim(), market: ['KOSPI', 'KOSDAQ'].includes(row.market) ? row.market : null, securityType: row.securityType ?? null }
        cache.set('sn:' + row.symbol, { value, expires: clock() + 6 * 3600_000 })
        names.set(row.symbol, value)
      }
      // Symbols Toss did not describe are not asked again for 30 minutes (rankings poll every 15-30 s).
      for (const symbol of missing) if (!names.has(symbol)) cache.set('sn:' + symbol, { value: null, expires: clock() + 30 * 60_000 })
      return names
    },
    async calendar(market) {
      if (!['KR', 'US'].includes(market)) fail(400, 'TOSS_INVALID_MARKET')
      return cached('cal:' + market, 300_000, () => request('/api/v1/market-calendar/' + market))
    },
  }
  return api
}

export function configureToss(env = process.env) {
  const config = tossConfig(env)
  return createTossProvider({ clientId: config.clientId, clientSecret: config.clientSecret, enabled: config.enabled, timeoutMs: config.timeoutMs, scale: config.scale })
}

// ---- Minute aggregation from 1m bars (the API only offers 1m and 1d) ----
// Input bars carry their START time. Buckets are aligned to the regular-session open (anchor, minutes after local midnight:
// KR 09:00 = 540, US 09:30 = 570) so pre/after-market bars (merged KRX+NXT / extended US) never shift regular-session buckets.
export const sessionAnchor = { 'Asia/Seoul': 540, 'America/New_York': 570 }
export function aggregateMinutes(bars, minutes, { timeZone = 'Asia/Seoul', now = Date.now(), anchor = sessionAnchor[timeZone] ?? 0 } = {}) {
  if (![5, 15, 30, 60].includes(minutes)) throw new ProviderError(400, 'TOSS_UNSUPPORTED_INTERVAL')
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
  const buckets = new Map()
  for (const bar of [...bars].sort((a, b) => a.time.localeCompare(b.time))) {
    const t = Date.parse(bar.time)
    const [hour, minute] = parts.format(t).split(':').map(Number)
    const local = hour * 60 + minute
    const bucketLocal = anchor + Math.floor((local - anchor) / minutes) * minutes
    const start = t - (local - bucketLocal) * 60_000 - (t % 60_000)
    const bucket = buckets.get(start)
    if (!bucket) buckets.set(start, { time: new Date(start).toISOString(), open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume ?? 0, count: 1 })
    else {
      bucket.high = Math.max(bucket.high, bar.high); bucket.low = Math.min(bucket.low, bar.low)
      bucket.close = bar.close; bucket.volume += bar.volume ?? 0; bucket.count++
    }
  }
  // A bucket whose window has not ended yet is provisional; gaps are left empty, never filled.
  return [...buckets.entries()].sort(([a], [b]) => a - b).map(([start, bucket]) => ({ ...bucket, confirmed: now >= start + minutes * 60_000 }))
}
