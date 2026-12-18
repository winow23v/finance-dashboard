// Screener snapshot: one batch calculation over the already collected daily bars, shared by every member.
// No per-symbol provider calls; the only outside read is the KOSPI daily series (owner feed, one call per snapshot).
import { setImmediate as yieldLoop } from 'node:timers/promises'
import { ProviderError } from './public-provider.mjs'
import { screenSymbol, thresholds } from './signals-provider.mjs'
import { longBreakoutMinBars } from './discovery-signals-provider.mjs'
import { usNames } from './us-overview-provider.mjs'

// Data versions and freshness are looked at this often; a market is recalculated only when its data version changes.
const checkEveryMs = 5 * 60_000
// Some gaps leave the data version unchanged (no KOSPI series from the live feed, a file that could not be read):
// such a calculation is repeated this much later.
const retryMs = 60 * 60_000
const krMarkets = ['KOSPI', 'KOSDAQ']

export function createScreener({ krx, memberUs, toss, discovery, themes, clock = Date.now, log = () => {} }) {
  let snapshot, checkedAt = -Infinity, building
  const results = {} // market -> { version, meta, hits, computedAt, computeMs, staleAt, failed }

  // `sink` is the auto-discovery collector of this run: it judges the same loaded bars, so nothing is read twice.
  async function screen(stocks, market, exchange, context, date, hits, undetermined, sink) {
    let analyzed = 0, insufficient = 0, delayed = 0, estimated = 0, count = 0
    const staleAt = []
    for (const stock of stocks) {
      if (++count % 50 === 0) await yieldLoop()
      // A series that does not reach the market's latest confirmed day is not judged as if it did.
      const info = { m: market, x: typeof exchange === 'function' ? exchange(stock.symbol) : exchange, s: stock.symbol, n: stock.name }
      const long = stock.older && { older: stock.older, marketCap: stock.marketCap, shareClass: stock.shareClass }
      if (stock.bars.at(-1)?.date !== date) { sink?.add(info, stock.bars, date, [], undefined, long); delayed++; continue }
      if (stock.bars.length < thresholds.emaMinBars) insufficient++
      if (stock.bars.length < 2) { sink?.add(info, stock.bars, date, [], undefined, long); continue }
      analyzed++
      if (stock.staleAt !== undefined) staleAt.push(stock.staleAt)
      if (!stock.bars.slice(-(thresholds.turnoverAverage + 1)).every(bar => Number.isFinite(bar.turnover))) estimated++
      const found = screenSymbol(info, stock.bars, context, undetermined)
      hits.push(...found)
      sink?.add(info, stock.bars, date, found, stock.staleAt, long)
    }
    return { counts: { analyzed, insufficient, delayed, estimated }, staleAt }
  }

  async function korea(sink) {
    let index
    if (toss?.enabled && toss.configured) {
      index = await toss.indicatorCandles('KOSPI', { interval: '1d', count: 200 })
        .then(result => result.bars.length ? new Map(result.bars.map(bar => [bar.tradingDate, bar.close])) : undefined, () => undefined)
    }
    const hits = [], undetermined = {}
    const total = { tradingDate: null, universe: 0, analyzed: 0, insufficient: 0, suspended: 0, basisBreak: 0, delayed: 0, estimated: 0 }
    const series = []
    for (const market of krMarkets) {
      const found = await krx.screenerSeries(market, 260, longBreakoutMinBars + 30)
      if (!found) throw new ProviderError(503, 'SCREENER_KRX_UNAVAILABLE')
      series.push([market, found])
    }
    // Both boards are judged on the same latest day; a board collected later is counted as delayed, not as current.
    total.tradingDate = series.map(([, found]) => found.date).sort().at(-1)
    const pass = themes?.begin()
    for (const [, found] of series) for (const stock of found.stocks) pass?.add(stock.symbol, stock.bars, total.tradingDate)
    pass?.finish(total.tradingDate)
    for (const [market, found] of series) {
      const { counts } = await screen(found.stocks, 'KR', market, { index }, total.tradingDate, hits, undetermined, sink)
      total.universe += found.stocks.length + found.suspended
      total.suspended += found.suspended
      total.basisBreak += found.basisBreak
      for (const key of Object.keys(counts)) total[key] += counts[key]
    }
    // A board that has not reached the judged day is named, so a partial result is never read as the whole market.
    const pendingBoards = series.filter(([, found]) => found.date !== total.tradingDate).map(([market]) => market)
    await sink?.finish({ date: total.tradingDate, suspended: total.suspended, complete: !pendingBoards.length })
    return { meta: { ...total, undetermined, index: index ? 'KOSPI' : null, flows: false, pendingBoards }, hits,
      // A series that has not reached the judged day yet is asked for again as well.
      retry: !index?.has(total.tradingDate) && Boolean(toss?.enabled && toss.configured) }
  }

  async function america(sink) {
    const series = await memberUs.screenerSeries()
    const date = series.stocks.map(stock => stock.bars.at(-1)?.date).filter(Boolean).sort().at(-1) ?? null
    const index = series.index.length ? new Map(series.index.map(bar => [bar.date, bar.close])) : undefined
    const hits = [], undetermined = {}
    const stocks = series.stocks.map(stock => ({ ...stock, name: usNames[stock.symbol] ?? stock.symbol }))
    const { counts, staleAt } = await screen(stocks, 'US', 'US', { index }, date, hits, undetermined, sink)
    await sink?.finish({ date, unreadable: series.failed })
    return { meta: { tradingDate: date, universe: series.stocks.length + series.failed, suspended: 0, basisBreak: 0, failed: series.failed, ...counts, undetermined,
      index: index ? 'S&P 500' : null, flows: false }, hits, staleAt, retry: series.failed > 0 }
  }

  const sources = { KR: [korea, krx], US: [america, memberUs] }

  /** Recalculates the markets whose data changed; the others keep their result and its calculation time. */
  async function update() {
    for (const [market, [run, source]] of Object.entries(sources)) {
      if (!source) continue
      const previous = results[market]
      const version = await source.screenerVersion()
      if (previous && !previous.failed && previous.version === version && !(previous.retry && clock() - previous.computedAt > retryMs)) continue
      const started = clock()
      try {
        const result = await run(await discovery?.begin(market, version))
        results[market] = { ...result, version, computedAt: clock(), computeMs: clock() - started }
      } catch (error) {
        discovery?.fail(market)
        log({ event: 'screener-failed', market, code: error?.code ?? 'SCREENER_FAILED' })
        // The last good result stays, marked with its own date; it is never presented as the newest.
        results[market] = { ...(previous?.meta?.tradingDate ? previous : { hits: [] }), failed: true }
      }
    }
  }

  // Freshness is judged apart from the calculation: the same result can become an earlier day's result.
  async function assemble() {
    const markets = {}, hits = []
    let computedAt = 0, computeMs = 0
    for (const [market, [, source]] of Object.entries(sources)) {
      const result = results[market]
      if (!source) { markets[market] = { status: 'unsupported' }; continue }
      if (!result?.meta) { markets[market] = { status: 'failed' }; continue }
      // Analyzed stocks already past their next session; a market is behind when that is most of them.
      const outdated = (result.staleAt ?? []).filter(at => at <= clock()).length
      const behind = market === 'KR' ? Boolean(await source.screenerStale?.()) : outdated * 2 > result.meta.analyzed
      markets[market] = { status: result.failed || behind ? 'stale' : 'available', ...result.meta, outdated }
      for (const hit of result.hits) hits.push(hit)
      computedAt = Math.max(computedAt, result.computedAt)
      computeMs += result.computeMs
    }
    return { computedAt: new Date(computedAt || clock()).toISOString(), computeMs, markets, hits }
  }

  return async function current() {
    if (building) return snapshot ?? building
    if (snapshot && clock() - checkedAt < checkEveryMs) return snapshot
    building = (async () => {
      await update()
      snapshot = await assemble()
      checkedAt = clock()
      return snapshot
    })().finally(() => { building = undefined })
    // An older result is served while a newer one is being calculated.
    return snapshot ?? building
  }
}
