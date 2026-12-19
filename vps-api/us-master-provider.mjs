// Owner-only US market data from the Toss Securities Open API: the listed-symbol master (search index) and per-symbol
// daily history. Nothing here is served to other members, fed to the shared screener/discovery or mixed with yfinance bars.
// - The master is refreshed on demand (first owner search after the 24 h TTL); there is no background timer.
// - Daily bars are fetched only for the symbol that is asked for. There is no bulk candle collection.
import { readFile, rename, writeFile } from 'node:fs/promises'
import { newYorkDay, instantAt, usKnown, usTradingDay } from './challenge-schedule-provider.mjs'
import { ProviderError } from './public-provider.mjs'
import { usTickerSchema } from './us-market-provider.mjs'

export const usExchanges = ['NASDAQ', 'NYSE', 'AMEX', 'US_ETC']
const source = 'Toss Securities Open API'
const tickerPattern = new RegExp(usTickerSchema.pattern)
const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
/** Toss writes share classes with a dot (BRK.B); the app's ticker form uses a hyphen (BRK-B). */
export const appSymbol = value => {
  const symbol = String(value ?? '').toUpperCase().replace(/\./g, '-')
  return tickerPattern.test(symbol) ? symbol : null
}
export function securityKind(type) {
  if (type === 'ETF' || type === 'FOREIGN_ETF') return 'ETF'
  if (type === 'ETN') return 'ETN'
  if (type === 'REIT') return 'REIT'
  if (type === 'DEPOSITARY_RECEIPT') return 'ADR'
  if (type === 'STOCK' || type === 'FOREIGN_STOCK') return 'STOCK'
  return 'OTHER'
}

// What a search can be narrowed to. A type the provider did not report ('OTHER') belongs to none of them.
export const searchTypes = Object.freeze({ STOCK: ['STOCK', 'ADR', 'REIT'], ETP: ['ETF', 'ETN'], ETF: ['ETF'], ETN: ['ETN'] })

const dayMs = 86_400_000
export function createUsMaster({ toss, file, clock = Date.now, ttlMs = dayMs, retryMs = 10 * 60_000, log = () => {} }) {
  let data = null // { refreshedAt, namesComplete, items: [{ symbol, raw, name, englishName, exchange, type }] }
  let index = [], bySymbol = new Map()
  let loading = null, refreshing = null, retryAt = 0, lastError = null
  const use = next => {
    data = next
    index = next.items.map(item => ({ item, ticker: normalize(item.symbol), name: normalize(item.name), english: normalize(item.englishName) }))
    bySymbol = new Map(next.items.map(item => [item.symbol, item]))
  }
  const load = () => loading ??= (async () => {
    if (!file) return
    try {
      const saved = JSON.parse(await readFile(file, 'utf8'))
      if (saved?.version === 1 && Number.isFinite(Date.parse(saved.refreshedAt)) && Array.isArray(saved.items)
        && saved.items.length && saved.items.every(item => item && appSymbol(item.symbol) === item.symbol && typeof item.name === 'string')) use(saved)
    } catch { /* no saved copy: the first owner search builds one */ }
  })()

  async function build() {
    const found = new Map()
    for (const exchange of usExchanges) {
      const rows = await toss.listedStocks(exchange)
      if (!Array.isArray(rows)) throw new ProviderError(502, 'TOSS_INVALID_RESPONSE')
      for (const row of rows) {
        const symbol = appSymbol(row?.symbol)
        if (!symbol || found.has(symbol) || row.securityType === 'STOCK_WARRANTS' || typeof row.name !== 'string') continue
        found.set(symbol, { symbol, raw: String(row.symbol).toUpperCase(), name: row.name.trim() || symbol, englishName: null, exchange, type: securityKind(row.securityType) })
      }
    }
    // A list that shrank to a fraction is a provider fault, not a mass delisting: keep the last good copy.
    if (!found.size || (data && found.size < data.items.length * 0.8)) throw new ProviderError(502, 'TOSS_MASTER_INCOMPLETE')
    for (const [symbol, item] of found) item.englishName = bySymbol.get(symbol)?.englishName ?? null
    const unnamed = [...found.values()].filter(item => !item.englishName)
    let namesComplete = true
    for (let start = 0; start < unnamed.length; start += 200) {
      const batch = unnamed.slice(start, start + 200)
      let infos
      try { infos = await toss.stockInfos(batch.map(item => item.raw)) } catch { namesComplete = false; continue }
      for (const info of Array.isArray(infos) ? infos : []) {
        const item = found.get(appSymbol(info?.symbol))
        if (item && typeof info.englishName === 'string' && info.englishName.trim()) item.englishName = info.englishName.trim()
      }
    }
    const next = { version: 1, refreshedAt: new Date(clock()).toISOString(), namesComplete, items: [...found.values()] }
    use(next)
    if (file) {
      try {
        await writeFile(file + '.tmp', JSON.stringify(next), { mode: 0o640 })
        await rename(file + '.tmp', file)
      } catch { log({ event: 'us-master-save-failed' }) }
    }
    log({ event: 'us-master-refreshed', count: next.items.length, namesComplete })
  }

  function refreshIfDue() {
    const age = data ? clock() - Date.parse(data.refreshedAt) : Infinity
    const due = age >= (data?.namesComplete === false ? 3_600_000 : ttlMs)
    if (!due || refreshing || clock() < retryAt || !toss.enabled || !toss.configured) return
    refreshing = build().then(() => { lastError = null }, error => {
      lastError = error?.code ?? 'TOSS_INVALID_RESPONSE'
      retryAt = clock() + retryMs
      log({ event: 'us-master-refresh-failed', code: lastError })
    }).finally(() => { refreshing = null })
  }

  return {
    async search(query, { type, limit = 20 } = {}) {
      const wanted = searchTypes[type]
      await load()
      refreshIfDue()
      const q = normalize(query)
      const ranked = []
      if (q) for (const entry of index) {
        if (wanted && !wanted.includes(entry.item.type)) continue
        let rank
        if (entry.ticker === q) rank = 0
        else if (entry.name === q || entry.english === q) rank = 1
        else if (entry.ticker.startsWith(q)) rank = 2
        else if (entry.name.startsWith(q) || entry.english.startsWith(q)) rank = 3
        else if (q.length >= 2 && (entry.name.includes(q) || entry.english.includes(q))) rank = 4
        else continue
        ranked.push([rank, entry.item])
      }
      ranked.sort(([a, x], [b, y]) => a - b || x.symbol.length - y.symbol.length || (x.symbol < y.symbol ? -1 : 1))
      return { status: data ? 'ready' : refreshing ? 'building' : 'unavailable', error: data ? null : lastError,
        total: data?.items.length ?? 0, refreshedAt: data?.refreshedAt ?? null, source,
        items: ranked.slice(0, limit).map(([, { raw: _raw, ...item }]) => item) }
    },
    async find(symbol) {
      await load()
      const item = bySymbol.get(symbol)
      return item ?? null
    },
    /** Display names of known symbols from the saved list: no provider call and no refresh. Unknown ones are left out. */
    async names(symbols) {
      await load()
      const found = {}
      for (const symbol of symbols) {
        const item = bySymbol.get(symbol)
        const name = item && (item.name !== symbol ? item.name : item.englishName)
        if (name) found[symbol] = name
      }
      return found
    },
    /** For tests: the refresh started by the last search, if any. */
    settled: () => refreshing ?? Promise.resolve(),
  }
}

/**
 * Last New York date whose daily bar may be treated as final. Today's bar keeps moving until the extended session is
 * over (20:00 ET), so it counts only from 20:05 ET; this margin is this project's rule, not a provider guarantee.
 */
export function lastFinalUsDay(now) {
  const today = newYorkDay(now)
  return now >= instantAt(today, '20:05', 'America/New_York') ? today : new Date(Date.parse(today + 'T12:00:00Z') - dayMs).toISOString().slice(0, 10)
}
export function lastTradingDayOnOrBefore(day) {
  let current = day
  for (let guard = 0; guard < 15; guard++) {
    if (!usKnown(current)) return null
    if (usTradingDay(current)) return current
    current = new Date(Date.parse(current + 'T12:00:00Z') - dayMs).toISOString().slice(0, 10)
  }
  return null
}

// A known trading session with no bar between two bars is a hole. Outside the kept calendar years only a long gap is detectable.
export function missingBetween(before, after) {
  if ((Date.parse(after) - Date.parse(before)) / dayMs > 10) return true
  for (let time = Date.parse(before + 'T12:00:00Z') + dayMs; ; time += dayMs) {
    const day = new Date(time).toISOString().slice(0, 10)
    if (day >= after) return false
    if (usKnown(day) && usTradingDay(day)) return true
  }
}

function cleanBars(bars, lastFinal) {
  const byDay = new Map()
  for (const bar of bars ?? []) {
    const { tradingDate, open, high, low, close, volume, currency } = bar
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tradingDate ?? '') || tradingDate > lastFinal) continue
    if (currency && currency !== 'USD') continue
    if (![open, high, low, close].every(value => Number.isFinite(value) && value > 0) || !Number.isFinite(volume) || volume < 0
      || high < Math.max(open, close) || low > Math.min(open, close)) continue
    byDay.set(tradingDate, { tradingDate, open, high, low, close, volume: Math.round(volume) })
  }
  return [...byDay.values()].sort((a, b) => (a.tradingDate < b.tradingDate ? -1 : 1))
}

/** Daily history of one US symbol in the shape of the yfinance history route, on Toss's split-adjusted basis. */
export function createTossUsHistory({ toss, master, clock = Date.now, ttlMs = 10 * 60_000, missTtlMs = 60_000, maxEntries = 40, bars = 550 }) {
  const cache = new Map(), inflight = new Map()

  async function load(symbol) {
    const listing = await master.find(symbol)
    const code = listing?.raw ?? symbol.replace(/-/g, '.')
    // Sequential on purpose: one symbol never has more than one chart request in flight.
    const adjusted = await toss.candles(code, { interval: '1d', adjusted: true, count: bars })
    const raw = await toss.candles(code, { interval: '1d', adjusted: false, count: bars })
    const now = clock(), lastFinal = lastFinalUsDay(now)
    const series = cleanBars(adjusted.bars, lastFinal), original = cleanBars(raw.bars, lastFinal)
    if (series.length < 2) return { status: 'unavailable', reason: 'not-published' }
    const rawByDay = new Map(original.map(bar => [bar.tradingDate, bar]))
    const datesMatch = original.length === series.length && series.every(bar => rawByDay.has(bar.tradingDate))
    const gap = series.some((bar, i) => i > 0 && missingBetween(series[i - 1].tradingDate, bar.tradingDate))
    const last = series.at(-1), previous = series.at(-2)
    const expected = lastTradingDayOnOrBefore(lastFinal)
    const stale = expected !== null && last.tradingDate < expected
    const change = last.close - previous.close
    return { status: stale ? 'stale' : 'available', reason: stale ? 'not-published' : null, source,
      collectedAt: new Date(now).toISOString(), tradingDate: last.tradingDate,
      analysisStatus: series.length >= 260 ? 'available' : 'insufficient-history',
      quote: { ...last, change, changePercent: change / previous.close * 100 },
      ...(listing && { listing: { name: listing.name, englishName: listing.englishName, exchange: listing.exchange, type: listing.type } }),
      history: { currency: 'USD', timeZone: 'America/New_York', adjustment: 'split-adjusted', adjustmentVerification: 'provider-declared',
        volumeAdjustment: 'unknown', completeness: datesMatch && !gap ? 'complete' : 'missing-observations', bars: series,
        rawCloses: original.map(bar => [bar.tradingDate, bar.close]) } }
  }

  return function history(symbol) {
    if (!tickerPattern.test(symbol)) return Promise.resolve({ status: 'unavailable', reason: 'unsupported' })
    const hit = cache.get(symbol)
    // A cached answer does not survive the moment a new daily bar becomes final.
    if (hit && hit.expires > clock() && hit.finalDay === lastFinalUsDay(clock())) return Promise.resolve(hit.value)
    if (inflight.has(symbol)) return inflight.get(symbol)
    const promise = load(symbol).catch(error => {
      if (error?.status === 404 || error?.code === 'TOSS_BAD_REQUEST') return { status: 'unavailable', reason: 'unsupported' }
      throw error
    }).then(value => {
      cache.delete(symbol)
      cache.set(symbol, { value, finalDay: lastFinalUsDay(clock()), expires: clock() + (value.status === 'available' ? ttlMs : missTtlMs) })
      if (cache.size > maxEntries) cache.delete(cache.keys().next().value)
      return value
    }).finally(() => inflight.delete(symbol))
    inflight.set(symbol, promise)
    return promise
  }
}
