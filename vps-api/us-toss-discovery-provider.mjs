// Owner-only US auto-discovery and signals on Toss daily bars. Separate from the shared screener and discovery: its own
// universe, its own discovery store, its own signal snapshot and its own files. Only owner routes may call this module.
// - A run starts only when the owner opens one of those routes and the last final US session has no result yet. No timer.
// - Symbols are read one at a time (two candle requests each), paced far below the provider limit, without the shared
//   provider cache and without counting toward the circuit breaker that order fills and challenge quotes depend on.
// - A symbol Toss cannot answer takes its whole yfinance series when there is one. Bars of the two are never combined.
import { constants } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { discoveryConfig, exclusionOf, usFunds } from './discovery-signals-provider.mjs'
import { createDiscovery } from './discovery-store-provider.mjs'
import { listView, overviewView, screenSymbol, thresholds } from './signals-provider.mjs'
import { usNames } from './us-overview-provider.mjs'
import { appSymbol, lastFinalUsDay, lastTradingDayOnOrBefore, missingBetween } from './us-master-provider.mjs'

export const tossDiscoveryLimits = Object.freeze({
  symbols: 400, bars: 260, pauseMs: 800,
  // Consecutive provider failures after which the rest of the run uses yfinance only.
  transientFailures: 3,
  // Share of the universe that may still lack the judged day's bar in a run that counts as finished (the discovery store's limit).
  missingShare: 0.2,
  retryMs: 60 * 60_000, attemptsPerDay: 3,
})
const analysedTypes = new Set(['STOCK', 'ADR'])
const analysedExchanges = new Set(['NASDAQ', 'NYSE', 'AMEX'])
// About this one symbol; every other Toss error says something about the provider.
const symbolErrors = new Set(['TOSS_BAD_REQUEST', 'TOSS_INVALID_SYMBOL'])
const transientErrors = new Set(['TOSS_UNAVAILABLE', 'TOSS_CONNECTION_ERROR', 'TOSS_INVALID_RESPONSE'])

const validSnapshot = value => value?.version === 1 && typeof value.date === 'string' && value.meta && typeof value.meta === 'object'
  && Array.isArray(value.hits) && Array.isArray(value.yahoo)

// Series that no rule may read, discovery or signals: broken bars, a missing session, or a last bar without trading.
const holed = bars => bars.some((bar, i) => i > 0 && missingBetween(bars[i - 1].date, bar.date))
const broken = (bars, date) => exclusionOf(bars, date) === 'anomaly' || holed(bars)
const unusable = (bars, date) => broken(bars, date) || exclusionOf(bars, date) === 'suspended'

function barsThrough(rows, date, limit) {
  const byDay = new Map()
  for (const row of rows ?? []) {
    const { tradingDate, open: first, high, low, close, volume } = row
    if (typeof tradingDate !== 'string' || tradingDate > date) continue
    byDay.set(tradingDate, { date: tradingDate, open: first, high, low, close, volume })
  }
  return [...byDay.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-limit)
}

export function createTossUsDiscovery({ toss, master, memberUs, files = {}, clock = Date.now, log = () => {},
  sleep = (ms, signal) => delay(ms, undefined, { signal, ref: false }), limits = tossDiscoveryLimits }) {
  const discovery = createDiscovery({ file: files.discovery, clock, log })
  let snapshot = null, loading, running = null, controller = null, closed = false
  // Attempts for one session day. In memory: after a restart an unfinished day may simply be tried again.
  let attempt = { date: null, count: 0, at: -Infinity }
  let progress = { done: 0, total: 0 }

  const load = () => loading ??= (async () => {
    if (!files.signals) return
    let handle
    try {
      handle = await open(files.signals, constants.O_RDONLY | constants.O_NOFOLLOW)
      const saved = JSON.parse(await handle.readFile('utf8'))
      if (validSnapshot(saved)) snapshot = saved
    } catch (error) {
      if (error.code !== 'ENOENT') log({ event: 'toss-discovery-load-failed', code: error.code ?? 'INVALID' })
    } finally { await handle?.close() }
  })()

  async function save() {
    if (!files.signals) return
    const temporary = `${files.signals}.${process.pid}.tmp`
    try {
      await rm(temporary, { force: true })
      const handle = await open(temporary, 'wx', 0o600)
      try { await handle.writeFile(JSON.stringify(snapshot)); await handle.sync() } finally { await handle.close() }
      await rename(temporary, files.signals)
    } catch (error) {
      log({ event: 'toss-discovery-save-failed', code: error.code ?? 'UNKNOWN' })
      await rm(temporary, { force: true }).catch(() => {})
    }
  }

  async function universe(source) {
    // An empty query only loads the listing master and starts its refresh when that is due.
    await master.search('')
    await master.settled()
    const yahoo = await Promise.resolve(memberUs?.screenerSymbols?.()).catch(() => null) ?? []
    const ranked = []
    for (const duration of ['1d', '1w']) {
      if (!source.usable) break
      try {
        const result = await toss.rankings({ market: 'US', duration, type: 'MARKET_TRADING_AMOUNT', count: 100, background: true })
        for (const row of result.rankings) { const symbol = appSymbol(row.symbol); if (symbol) ranked.push(symbol) }
      } catch (error) {
        if (!symbolErrors.has(error?.code)) source.stop(error)
      }
    }
    const previous = snapshot?.candidates ?? []
    const collected = new Set(yahoo), out = []
    for (const symbol of new Set([...previous, ...yahoo, ...ranked])) {
      if (out.length >= limits.symbols) break
      if (usFunds.has(symbol)) continue
      const listing = await master.find(symbol)
      // The listing type decides what is a stock. Without one, only symbols the existing collector already analyses are taken.
      if (listing ? !analysedTypes.has(listing.type) || !analysedExchanges.has(listing.exchange) : !collected.has(symbol)) continue
      out.push({ symbol, raw: listing?.raw ?? symbol.replace(/-/g, '.'), name: listing?.name ?? usNames[symbol] ?? symbol })
    }
    return out
  }

  async function yahooBars(symbol, date) {
    const data = await Promise.resolve(memberUs?.stock?.(symbol)).catch(() => null)
    return data?.history?.bars ? barsThrough(data.history.bars, date, limits.bars) : []
  }

  async function run(date, signal) {
    const started = clock()
    const source = { usable: Boolean(toss.enabled && toss.configured), error: null, failures: 0,
      stop(error) { this.usable = false; this.error = error?.code ?? 'TOSS_INVALID_RESPONSE' } }
    const list = await universe(source)
    progress = { done: 0, total: list.length }
    if (!list.length) throw Object.assign(new Error('empty universe'), { code: source.error ?? 'EMPTY_UNIVERSE' })
    const collector = await discovery.begin('US', `${date}:${attempt.count}:${started}`)
    if (!collector) return
    let index
    const indexData = await Promise.resolve(memberUs?.indexAnalysis?.('^GSPC')).catch(() => null)
    const indexBars = barsThrough(indexData?.history?.bars, date, limits.bars)
    if (indexBars.length) index = new Map(indexBars.map(bar => [bar.date, bar.close]))
    const hits = [], undetermined = {}, yahoo = []
    const counts = { analyzed: 0, insufficient: 0, suspended: 0, delayed: 0, failed: 0, estimated: 0 }
    for (const item of list) {
      signal.throwIfAborted()
      let bars = [], asked = false
      if (source.usable) {
        asked = true
        try {
          const result = await toss.candles(item.raw, { interval: '1d', adjusted: true, count: limits.bars, background: true })
          bars = barsThrough(result.bars, date, limits.bars)
          source.failures = 0
        } catch (error) {
          if (symbolErrors.has(error?.code)) source.failures = 0
          else if (!transientErrors.has(error?.code) || ++source.failures >= limits.transientFailures) source.stop(error)
        }
      }
      if (bars.at(-1)?.date !== date || broken(bars, date)) {
        const fallback = await yahooBars(item.symbol, date)
        if (fallback.length && (!bars.length || fallback.at(-1).date === date && !unusable(fallback, date))) { bars = fallback; yahoo.push(item.symbol) }
      }
      // `bars` lives for this iteration only: what is kept is the discovery row and the signal hits.
      const info = { m: 'US', x: 'US', s: item.symbol, n: item.name }
      if (!bars.length) { counts.failed++; collector.add(info, bars, date) }
      else if (bars.at(-1).date !== date) { counts.delayed++; collector.add(info, bars, date) }
      else if (unusable(bars, date)) {
        const suspended = !broken(bars, date)
        counts[suspended ? 'suspended' : 'failed']++
        // The store checks bars, not the calendar: a series with a missing session is handed over as unreadable.
        collector.add(info, holed(bars) ? [] : bars, date)
      } else {
        if (bars.length < thresholds.emaMinBars) counts.insufficient++
        if (bars.length < 2) collector.add(info, bars, date)
        else {
          counts.analyzed++
          counts.estimated++
          const found = screenSymbol(info, bars, { index }, undetermined)
          hits.push(...found)
          collector.add(info, bars, date, found)
        }
      }
      progress = { done: progress.done + 1, total: list.length }
      if (asked) await sleep(limits.pauseMs, signal)
    }
    // Toss answering is not enough: while many symbols have no bar for the day yet, the day stays open for a retry.
    const complete = !source.error && counts.delayed + counts.failed <= list.length * limits.missingShare
    const published = await collector.finish({ date, complete })
    if (published) {
      const view = (await discovery.view({ supported: { US: true } })).markets.US
      snapshot = { version: 1, date, config: discoveryConfig.version, complete, computedAt: new Date(clock()).toISOString(), computeMs: clock() - started,
        meta: { tradingDate: date, universe: list.length, basisBreak: 0, ...counts, undetermined, index: index ? 'S&P 500' : null, flows: false },
        yahoo, candidates: (view.rows ?? []).map(row => row.s), hits }
      await save()
    }
    log({ event: 'toss-discovery-run', date, universe: list.length, analyzed: counts.analyzed, yahoo: yahoo.length, published, code: source.error })
  }

  const expectedDay = () => lastTradingDayOnOrBefore(lastFinalUsDay(clock()))

  function startIfDue() {
    const date = expectedDay()
    if (closed || running || !date) return
    if (snapshot && (snapshot.date > date || snapshot.date === date && snapshot.complete && snapshot.config === discoveryConfig.version)) return
    if (attempt.date !== date) attempt = { date, count: 0, at: -Infinity }
    if (attempt.count >= limits.attemptsPerDay || clock() - attempt.at < limits.retryMs) return
    attempt = { date, count: attempt.count + 1, at: clock() }
    progress = { done: 0, total: 0 }
    controller = new AbortController()
    running = run(date, controller.signal)
      .catch(error => { discovery.fail('US'); log({ event: 'toss-discovery-failed', code: error?.code ?? error?.name ?? 'UNKNOWN' }) })
      .finally(() => { running = null; attempt.at = clock() })
  }

  async function ready() {
    await load()
    startIfDue()
    const fallback = new Set(snapshot?.yahoo ?? [])
    return { tag: row => ({ ...row, src: fallback.has(row.s) ? 'yahoo' : 'toss' }),
      run: { running: Boolean(running), ...progress, expectedDate: expectedDay(),
        sources: snapshot ? { toss: snapshot.meta.analyzed - fallback.size, yahoo: fallback.size } : null } }
  }

  function screen() {
    if (!snapshot) return { computedAt: new Date(clock()).toISOString(), computeMs: 0, hits: [],
      markets: { KR: { status: 'unsupported' }, US: { status: running ? 'preparing' : 'failed' } } }
    const behind = snapshot.date < (expectedDay() ?? snapshot.date)
    return { computedAt: snapshot.computedAt, computeMs: snapshot.computeMs, hits: snapshot.hits,
      markets: { KR: { status: 'unsupported' }, US: { status: behind || !snapshot.complete ? 'stale' : 'available', ...snapshot.meta } } }
  }

  return {
    async discovery() {
      const state = await ready()
      const behind = async () => !snapshot || snapshot.date < (expectedDay() ?? snapshot.date) || !snapshot.complete
      const { markets } = await discovery.view({ supported: { US: true }, stale: { US: behind } })
      const US = markets.US.rows ? { ...markets.US, rows: markets.US.rows.map(state.tag) }
        : { ...markets.US, status: running ? 'preparing' : 'failed' }
      return { run: state.run, markets: { KR: { status: 'unsupported' }, US } }
    },
    async overview(options) {
      const state = await ready()
      const view = overviewView(screen(), { ...options, owner: true })
      for (const lists of Object.values(view.top)) lists.US = (lists.US ?? []).map(state.tag)
      return { ...view, watch: view.watch.map(state.tag), run: state.run }
    },
    async list(options) {
      const state = await ready()
      const view = listView(screen(), { ...options, owner: true })
      return { ...view, items: view.items.map(state.tag) }
    },
    close() { closed = true; controller?.abort() },
    /** For tests. */
    settled: () => running ?? Promise.resolve(),
  }
}
