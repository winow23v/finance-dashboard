// Auto-discovery results: filled by the screener's batch pass over the already loaded daily bars, kept in one JSON file,
// read by GET /api/v1/discovery. Reading never calculates anything. Public market data only, one result for all members.
import { constants } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { discoveryConfig, evaluateLongBreakout, evaluateStock, exclusionOf, longBreakoutMinBars, longClassKnown, longExcluded, strategies, usFunds } from './discovery-signals-provider.mjs'

const markets = ['KR', 'US']
// Signals against the KOSPI index come from the owner-only feed; this result is shared by all members.
const ownerOnly = (market, sig) => market === 'KR' && (sig === 'strong-vs-index' || sig === 'weak-vs-index')
// A run that could not judge this share of its universe on the latest day is a collection in progress.
const delayedLimit = 0.2
const validSaved = value => value && typeof value === 'object' && typeof value.tradingDate === 'string' && Array.isArray(value.rows)
  && value.excluded && typeof value.excluded === 'object'

export function createDiscovery({ file, clock = Date.now, log = () => {} } = {}) {
  let results = {}, loading, writing = Promise.resolve()
  const attempted = {} // market -> data version of the last run in this process, kept or not
  const pending = {} // market -> newer trading day whose collection was not complete
  const failed = {}

  function judgeLong(long, info, bars, date, extra) {
    if (longExcluded({ name: info.n, shareClass: extra.shareClass })) { long.excluded++; return }
    if (!longClassKnown(extra)) { long.unknownClass++; return }
    // Same data rules as the other strategies, except the history length, which is this strategy's own.
    const reason = exclusionOf(bars, date)
    if (reason && reason !== 'insufficient') { if (reason !== 'suspended') long.insufficient++; return }
    const { judged, ...found } = evaluateLongBreakout(bars, extra)
    if (!judged) { long.insufficient++; return }
    long.judged++
    if (found.tech) long.rows.push({ m: 'KR', x: info.x, s: info.s, n: info.n, ...found })
  }

  function load() {
    loading ??= (async () => {
      if (!file) return
      let handle
      try {
        handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
        const saved = JSON.parse(await handle.readFile('utf8'))
        for (const market of markets) if (validSaved(saved?.[market])) results[market] = saved[market]
      } catch (error) {
        if (error.code !== 'ENOENT') log({ event: 'discovery-load-failed', code: error.code ?? 'INVALID' })
      } finally { await handle?.close() }
    })()
    return loading
  }

  function save() {
    if (!file) return Promise.resolve()
    writing = writing.then(async () => {
      const temporary = `${file}.${process.pid}.tmp`
      try {
        await rm(temporary, { force: true })
        const handle = await open(temporary, 'wx', 0o600)
        try { await handle.writeFile(JSON.stringify(results)); await handle.sync() } finally { await handle.close() }
        await rename(temporary, file)
      } catch (error) {
        // The result stays available from memory; only surviving a restart is lost.
        log({ event: 'discovery-save-failed', code: error.code ?? 'UNKNOWN' })
        await rm(temporary, { force: true }).catch(() => {})
      }
    })
    return writing
  }

  /** A collector for one market run, or null when this data version and configuration were already analysed. */
  async function begin(market, version) {
    await load()
    const previous = results[market]
    if (attempted[market] === version) return null
    // A result saved before the breakout (or with older breakout rules) is calculated again; the recorded first days are kept.
    const longCurrent = market !== discoveryConfig.longBreakout.market || previous?.long?.version === discoveryConfig.longBreakout.version
    if (previous?.version === version && previous.config === discoveryConfig.version && longCurrent) return null
    const started = clock(), rows = [], staleTimes = []
    const excluded = { delayed: 0, insufficient: 0, suspended: 0, anomaly: 0, undated: 0, fund: 0 }
    let universe = 0, analyzed = 0, broken = false, priorDate
    // The long breakout judges its own population: what it could not judge is counted, so no result never reads as none found.
    const long = market === discoveryConfig.longBreakout.market ? { version: discoveryConfig.longBreakout.version, rows: [], judged: 0, insufficient: 0, unknownClass: 0, excluded: 0, minBars: longBreakoutMinBars } : null
    return {
      /** `hits` are the signal screener's rows for this stock, already calculated in the same pass. */
      add(info, bars, date, hits = [], staleAt, extra) {
        if (broken) return
        try {
          if (market === 'US' && usFunds.has(info.s)) { excluded.fund++; return }
          universe++
          if (long && extra) judgeLong(long, info, bars, date, extra)
          const reason = exclusionOf(bars, date)
          if (reason) { excluded[reason]++; return }
          analyzed++
          priorDate ??= bars.at(-2).date
          if (Number.isFinite(staleAt)) staleTimes.push(staleAt)
          const found = evaluateStock(bars, market)
          if (found) rows.push({ m: market, x: info.x, s: info.s, n: info.n, ...found,
            signals: hits.filter(hit => !ownerOnly(market, hit.sig)).map(({ sig, st }) => ({ sig, st })) })
        } catch (error) {
          broken = true
          log({ event: 'discovery-failed', market, code: error?.code ?? error?.name ?? 'UNKNOWN' })
        }
      },
      async finish({ date, suspended = 0, unreadable = 0, complete = true }) {
        attempted[market] = version
        universe += suspended + unreadable
        excluded.suspended += suspended
        excluded.anomaly += unreadable
        if (broken || !date || !analyzed) { failed[market] = true; return false }
        const whole = complete && excluded.delayed <= universe * delayedLimit
        // An older day never replaces a newer one, and a day still being collected never replaces a finished result.
        if (previous && (date < previous.tradingDate || !whole && !previous.partial)) {
          if (date > previous.tradingDate) pending[market] = date
          return false
        }
        // The first day already recorded is kept: recalculating on a window that has slid must not move it.
        if (previous && previous.config === discoveryConfig.version && (previous.tradingDate === date || previous.tradingDate === priorDate)) {
          const known = new Map(previous.rows.map(row => [row.s, row]))
          for (const row of rows) {
            const before = known.get(row.s)
            if (!before) continue
            const sameDay = previous.tradingDate === date
            if ((sameDay || before.st !== 'released' && row.st !== 'new') && before.first < row.first) row.first = before.first
            for (const item of row.strategies) {
              const was = before.strategies.find(entry => entry.id === item.id)
              if (was && (sameDay || was.st !== 'released' && item.st !== 'new') && was.first < item.first) item.first = was.first
            }
          }
        }
        staleTimes.sort((a, b) => a - b)
        results[market] = { tradingDate: date, version, config: discoveryConfig.version, analyzedAt: new Date(clock()).toISOString(),
          computeMs: clock() - started, universe, analyzed, excluded, ...(!whole && { partial: true }),
          ...(staleTimes.length && { staleAt: staleTimes[staleTimes.length >> 1] }), ...(long && { long }), rows }
        delete pending[market]
        delete failed[market]
        await save()
        return true
      },
    }
  }

  function fail(market) { failed[market] = true }

  /** Everything the screen shows. `stale` answers, per market, whether the source says its data is behind. */
  async function view({ supported = {}, stale = {}, limit = 600 } = {}) {
    await load()
    const out = {}
    for (const market of markets) {
      const result = results[market]
      if (!supported[market]) { out[market] = { status: 'unsupported' }; continue }
      if (!result) { out[market] = { status: failed[market] ? 'failed' : 'preparing' }; continue }
      const { rows, version: _version, config: _config, staleAt, long, ...meta } = result
      // Each class keeps its own share of the cap, so a long list of one cannot make another look empty.
      const longView = long && { ...long, total: long.rows.length, rows: ['met', 'near', 'overheated'].flatMap(tech => long.rows
        .filter(row => row.tech === tech).sort((a, b) => b.money - a.money || a.s.localeCompare(b.s)).slice(0, limit)) }
      const behind = failed[market] || pending[market] || (staleAt !== undefined ? staleAt <= clock() : await stale[market]?.().catch(() => true))
      const rank = { new: 0, kept: 1, released: 2 }
      const live = row => row.strategies.filter(item => item.st !== 'released').length
      const sorted = [...rows].sort((a, b) => rank[a.st] - rank[b.st] || live(b) - live(a) || b.money - a.money || a.s.localeCompare(b.s))
      const counts = Object.fromEntries(strategies.map(({ id }) => [id, rows.filter(row => row.strategies.some(item => item.id === id && item.st !== 'released')).length]))
      const found = rows.filter(row => row.st !== 'released')
      // Counted before the cap below, per filter the screen offers, so it can tell shown rows from all matching stocks.
      const totals = Object.fromEntries(['all', ...strategies.map(({ id }) => id)].map(id => {
        const states = id === 'all' ? rows.map(row => row.st) : rows.flatMap(row => row.strategies.filter(item => item.id === id).map(item => item.st))
        return [id, Object.fromEntries(Object.keys(rank).map(state => [state, states.filter(value => value === state).length]))]
      }))
      // Each state keeps its own share of the cap, so released rows cannot be pushed out by a long candidate list.
      const taken = ['new', 'kept', 'released'].flatMap(state => sorted.filter(row => row.st === state).slice(0, limit))
      out[market] = { status: behind ? 'stale' : 'available', ...meta, ...(pending[market] && { pendingDate: pending[market] }),
        ...(longView && { long: longView }), found: found.length, states: { new: found.filter(row => row.st === 'new').length, kept: found.filter(row => row.st === 'kept').length,
          released: rows.length - found.length }, counts, totals, rows: taken }
    }
    return { markets: out }
  }

  return { begin, fail, view }
}
