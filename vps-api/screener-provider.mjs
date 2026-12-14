// Screener snapshot: one batch calculation over the already collected daily bars, shared by every member.
// No per-symbol provider calls; the only outside read is the KOSPI daily series (owner feed, one call per snapshot).
import { setImmediate as yieldLoop } from 'node:timers/promises'
import { ProviderError } from './public-provider.mjs'
import { screenSymbol, thresholds } from './signals-provider.mjs'
import { usNames } from './us-overview-provider.mjs'

const checkEveryMs = 5 * 60_000
// Rebuilt at least hourly: collected data can become stale without any file changing.
const maxAgeMs = 60 * 60_000
const krMarkets = ['KOSPI', 'KOSDAQ']

export function createScreener({ krx, memberUs, toss, clock = Date.now, log = () => {} }) {
  let snapshot, version, checkedAt = -Infinity, building

  async function screen(stocks, market, exchange, context, date, hits, undetermined) {
    let analyzed = 0, insufficient = 0, delayed = 0, estimated = 0, outdated = 0, count = 0
    for (const stock of stocks) {
      if (++count % 50 === 0) await yieldLoop()
      // A series that does not reach the market's latest confirmed day is not judged as if it did.
      if (stock.bars.at(-1)?.date !== date) { delayed++; continue }
      if (stock.bars.length < thresholds.emaMinBars) insufficient++
      if (stock.bars.length < 2) continue
      analyzed++
      if (stock.delayed) outdated++
      if (!stock.bars.slice(-(thresholds.turnoverAverage + 1)).every(bar => Number.isFinite(bar.turnover))) estimated++
      hits.push(...screenSymbol({ m: market, x: typeof exchange === 'function' ? exchange(stock.symbol) : exchange, s: stock.symbol, n: stock.name }, stock.bars, context, undetermined))
    }
    return { analyzed, insufficient, delayed, estimated, outdated }
  }

  async function korea() {
    let index
    if (toss?.enabled && toss.configured) {
      index = await toss.indicatorCandles('KOSPI', { interval: '1d', count: 200 })
        .then(result => new Map(result.bars.map(bar => [bar.tradingDate, bar.close])), () => undefined)
    }
    const hits = [], undetermined = {}
    const total = { tradingDate: null, universe: 0, analyzed: 0, insufficient: 0, suspended: 0, basisBreak: 0, delayed: 0, estimated: 0, outdated: 0 }
    const series = []
    for (const market of krMarkets) {
      const found = await krx.screenerSeries(market)
      if (!found) throw new ProviderError(503, 'SCREENER_KRX_UNAVAILABLE')
      series.push([market, found])
    }
    // Both boards are judged on the same latest day; a board collected later is counted as delayed, not as current.
    total.tradingDate = series.map(([, found]) => found.date).sort().at(-1)
    for (const [market, found] of series) {
      const counts = await screen(found.stocks, 'KR', market, { index }, total.tradingDate, hits, undetermined)
      total.universe += found.stocks.length + found.suspended
      total.suspended += found.suspended
      total.basisBreak += found.basisBreak
      for (const key of Object.keys(counts)) total[key] += counts[key]
    }
    return { meta: { ...total, undetermined, index: index ? 'KOSPI' : null, flows: false,
      ...(series.some(([, found]) => found.stale) && { status: 'stale' }) }, hits }
  }

  async function america() {
    const series = await memberUs.screenerSeries()
    const date = series.stocks.map(stock => stock.bars.at(-1)?.date).filter(Boolean).sort().at(-1) ?? null
    const index = series.index.length ? new Map(series.index.map(bar => [bar.date, bar.close])) : undefined
    const hits = [], undetermined = {}
    const stocks = series.stocks.map(stock => ({ ...stock, name: usNames[stock.symbol] ?? stock.symbol }))
    const counts = await screen(stocks, 'US', 'US', { index }, date, hits, undetermined)
    return { meta: { tradingDate: date, universe: series.stocks.length + series.failed, suspended: 0, basisBreak: 0, failed: series.failed, ...counts, undetermined,
      // Mostly past their next session: this is an earlier day's result and is labelled as one.
      ...(counts.outdated * 2 > counts.analyzed && { status: 'stale' }),
      index: index ? 'S&P 500' : null, flows: false }, hits }
  }

  async function build() {
    const started = clock()
    const markets = {}, hits = []
    for (const [market, run, source] of [['KR', korea, krx], ['US', america, memberUs]]) {
      if (!source) { markets[market] = { status: 'unsupported' }; continue }
      try {
        const result = await run()
        markets[market] = { status: 'available', ...result.meta }
        for (const hit of result.hits) hits.push(hit)
      } catch (error) {
        log({ event: 'screener-failed', market, code: error?.code ?? 'SCREENER_FAILED' })
        // The last good result stays, marked with its own date; it is never presented as the newest.
        const previous = snapshot?.markets[market]
        markets[market] = previous?.tradingDate ? { ...previous, status: 'stale' } : { status: 'failed' }
        for (const hit of snapshot?.hits ?? []) if (hit.m === market) hits.push(hit)
      }
    }
    const computedAt = clock()
    return { computedAt: new Date(computedAt).toISOString(), computeMs: computedAt - started, markets, hits }
  }

  return async function current() {
    if (building) return snapshot ?? building
    const failed = snapshot && Object.values(snapshot.markets).some(market => market.status === 'failed' || market.status === 'stale')
    const expired = snapshot && clock() - Date.parse(snapshot.computedAt) > maxAgeMs
    if (snapshot && !expired && clock() - checkedAt < checkEveryMs) return snapshot
    building = (async () => {
      const next = (await Promise.all([krx?.screenerVersion(), memberUs?.screenerVersion()])).join('#')
      if (!snapshot || next !== version || failed || expired) {
        snapshot = await build()
        version = next
      }
      checkedAt = clock()
      return snapshot
    })().finally(() => { building = undefined })
    // An older result is served while a newer one is being calculated.
    return snapshot ?? building
  }
}
