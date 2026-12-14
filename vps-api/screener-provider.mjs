// Screener snapshot: one batch calculation over the already collected daily bars, shared by every member.
// No per-symbol provider calls; the only outside read is the KOSPI daily series (owner feed, one call per snapshot).
import { setImmediate as yieldLoop } from 'node:timers/promises'
import { ProviderError } from './public-provider.mjs'
import { screenSymbol, thresholds } from './signals-provider.mjs'
import { usNames } from './us-overview-provider.mjs'

const checkEveryMs = 60_000
const krMarkets = ['KOSPI', 'KOSDAQ']

export function createScreener({ krx, memberUs, toss, clock = Date.now, log = () => {} }) {
  let snapshot, version, checkedAt = -Infinity, building

  async function screen(stocks, market, exchange, context, date, hits) {
    let analyzed = 0, insufficient = 0, delayed = 0, estimated = 0, count = 0
    for (const stock of stocks) {
      if (++count % 50 === 0) await yieldLoop()
      // A series that does not reach the market's latest confirmed day is not judged as if it did.
      if (stock.bars.at(-1)?.date !== date) { delayed++; continue }
      if (stock.bars.length < thresholds.emaMinBars) insufficient++
      if (stock.bars.length < 2) continue
      analyzed++
      if (!stock.bars.slice(-23).every(bar => Number.isFinite(bar.turnover))) estimated++
      hits.push(...screenSymbol({ m: market, x: typeof exchange === 'function' ? exchange(stock.symbol) : exchange, s: stock.symbol, n: stock.name }, stock.bars, context))
    }
    return { analyzed, insufficient, delayed, estimated }
  }

  async function korea() {
    let index
    if (toss?.enabled && toss.configured) {
      index = await toss.indicatorCandles('KOSPI', { interval: '1d', count: 200 })
        .then(result => new Map(result.bars.map(bar => [bar.tradingDate, bar.close])), () => undefined)
    }
    const hits = []
    const total = { tradingDate: null, universe: 0, analyzed: 0, insufficient: 0, suspended: 0, basisBreak: 0, delayed: 0, estimated: 0 }
    for (const market of krMarkets) {
      const series = await krx.screenerSeries(market)
      if (!series) throw new ProviderError(503, 'SCREENER_KRX_UNAVAILABLE')
      const counts = await screen(series.stocks, 'KR', market, { index }, series.date, hits)
      total.tradingDate = series.date
      total.universe += series.stocks.length + series.suspended
      total.suspended += series.suspended
      total.basisBreak += series.basisBreak
      for (const key of Object.keys(counts)) total[key] += counts[key]
    }
    return { meta: { ...total, index: index ? 'KOSPI' : null, flows: false }, hits }
  }

  async function america() {
    const series = await memberUs.screenerSeries()
    const date = series.stocks.map(stock => stock.bars.at(-1)?.date).filter(Boolean).sort().at(-1) ?? null
    const index = series.index.length ? new Map(series.index.map(bar => [bar.date, bar.close])) : undefined
    const hits = []
    const stocks = series.stocks.map(stock => ({ ...stock, name: usNames[stock.symbol] ?? stock.symbol }))
    const counts = await screen(stocks, 'US', 'US', { index }, date, hits)
    return { meta: { tradingDate: date, universe: series.stocks.length + series.failed, suspended: 0, basisBreak: 0, failed: series.failed, ...counts,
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
    if (snapshot && clock() - checkedAt < checkEveryMs) return snapshot
    building = (async () => {
      const next = (await Promise.all([krx?.screenerVersion(), memberUs?.screenerVersion()])).join('#')
      if (!snapshot || next !== version || failed) {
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
