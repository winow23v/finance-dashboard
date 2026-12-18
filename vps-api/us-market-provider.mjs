import { healthMetadata, withHealthMetadata } from './public-provider.mjs'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { isDay } from './public-provider.mjs'

const tickerPattern = /^[A-Z][A-Z0-9]{0,9}(?:-[A-Z0-9]{1,5})?$/
export const usTickerSchema = { type: 'string', pattern: tickerPattern.source }
const source = 'Yahoo Finance via yfinance'
const reasons = ['not-published', 'provider-error', 'rate-limited', 'unsupported']
const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value))

function validBars(bars) {
  return Array.isArray(bars) && bars.length > 0 && bars.length <= 550 && bars.every((bar, index) => {
    const { tradingDate, open, high, low, close, volume } = bar ?? {}
    return isDay(tradingDate) && (!index || tradingDate > bars[index - 1].tradingDate) &&
      [open, high, low, close].every(value => Number.isFinite(value) && value > 0) &&
      high >= Math.max(open, close) && low <= Math.min(open, close) &&
      Number.isSafeInteger(volume) && volume >= 0
  })
}

export function configureMemberUsMarket({
  enabled = process.env.FINANCE_MEMBER_US_MARKET,
  root = process.env.US_MARKET_CACHE_DIR,
  queue = process.env.US_MARKET_QUEUE_DIR,
} = {}) {
  if (enabled !== '1') return
  if (!root || !isAbsolute(root) || (queue && !isAbsolute(queue))) return
  return createUsMarketProvider({ root, queue })
}

export function createUsMarketProvider({ root, queue, clock = Date.now }) {
  const pending = new Map()
  let queueWrite = Promise.resolve()
  function enqueue(symbol) {
    const request = queueWrite.then(async () => {
      const entries = await readdir(queue)
      if (entries.includes(symbol)) return 'collecting'
      if (entries.length >= 32) return 'rate-limited'
      await (await open(join(queue, symbol), 'wx', 0o640)).close()
      return 'collecting'
    }).catch(error => error.code === 'EEXIST' ? 'collecting' : 'provider-error')
    queueWrite = request
    return request
  }

  async function load(symbol, index) {
    let record
    try {
      record = JSON.parse(await readFile(join(root, index ? 'indices' : 'stocks', symbol + '.json'), 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return { status: 'unavailable', reason: 'not-published' }
      return { status: 'unavailable', reason: 'provider-error' }
    }
    if (record?.version !== 1 || record.symbol !== symbol) return { status: 'unavailable', reason: 'provider-error' }
    const { snapshot, attempt } = record
    const reason = reasons.includes(attempt?.reason) ? attempt.reason : null
    const telemetry = { usedCache: Boolean(snapshot), attemptedAt: attempt?.attemptedAt,
      retries: Number.isSafeInteger(attempt?.count) && attempt.count > 0 ? attempt.count - 1 : 0 }
    if (!snapshot) return withHealthMetadata({ status: 'unavailable', reason: reason ?? 'not-published' }, telemetry)
    const { raw, adjusted, tradingDate, observedAt, collectedAt, nextSessionClose } = snapshot
    if (!validBars(raw) || raw.at(-1).tradingDate !== tradingDate ||
      ![observedAt, collectedAt, nextSessionClose].every(validTime) ||
      Date.parse(collectedAt) < Date.parse(observedAt) || Date.parse(nextSessionClose) <= Date.parse(observedAt) ||
      (!index && (!validBars(adjusted) || adjusted.length !== raw.length ||
        adjusted.some((row, i) => row.tradingDate !== raw[i].tradingDate || row.volume !== raw[i].volume)))) {
      return { status: 'unavailable', reason: 'provider-error' }
    }
    const last = raw.at(-1)
    const previous = raw.at(-2)
    const change = previous ? last.close - previous.close : null
    // The collector runs at 06, 07, 08 and 10 KST with a 20 minute publication delay: in winter the 06:00
    // run is at the close itself, so the first run that can publish the new session is 07:00.
    const staleAt = Date.parse(nextSessionClose) + 90 * 60_000
    const stale = Boolean(reason) || clock() >= staleAt
    return withHealthMetadata({
      status: stale ? 'stale' : 'available', reason: reason ?? (stale ? 'not-published' : null),
      tradingDate, observedAt, collectedAt, source,
      // When this data turns stale without any file changing (0 = already, the last collection attempt failed).
      staleAt: reason ? 0 : staleAt,
      quote: { ...last, change, changePercent: previous ? change / previous.close * 100 : null },
      raw, adjusted,
    }, telemetry)
  }

  function read(symbol, index = false) {
    if (!pending.has(symbol)) pending.set(symbol, load(symbol, index).finally(() => pending.delete(symbol)))
    return pending.get(symbol)
  }

  async function analysis(symbol, index = false) {
    const result = await read(symbol, index)
    const { raw, adjusted, ...data } = result
    if (!raw) return withHealthMetadata(data, result[healthMetadata])
    const bars = index ? raw : adjusted
    return withHealthMetadata({ ...data, analysisStatus: bars.length >= 260 ? 'available' : 'insufficient-history',
      history: { currency: 'USD', timeZone: 'America/New_York',
        adjustment: index ? 'unadjusted' : 'total-return-adjusted', adjustmentVerification: 'provider-declared',
        volumeAdjustment: 'unknown', completeness: 'complete', bars,
        // Unadjusted closes of the same days: the price of a past trade is not the dividend-adjusted chart value.
        ...(!index && { rawCloses: raw.map(bar => [bar.tradingDate, bar.close]) }) } }, result[healthMetadata])
  }

  async function stock(symbol) {
    if (!tickerPattern.test(symbol)) return { status: 'unavailable', reason: 'unsupported' }
    return analysis(symbol)
  }

  const cachedSymbols = async folder => (await readdir(join(root, folder)).catch(() => []))
    .filter(file => file.endsWith('.json')).map(file => file.slice(0, -5)).sort()
  const asBars = bars => bars.map(({ tradingDate, open, high, low, close, volume }) => ({ date: tradingDate, open, high, low, close, volume }))

  return {
    // The unadjusted daily bars of a stock: what a past trade really paid (the analysis bars are dividend-adjusted).
    async executionBars(symbol) {
      if (!tickerPattern.test(symbol)) return null
      const result = await read(symbol, false)
      return result.raw ? result.raw.map(({ tradingDate, open, high, low, close, volume }) => ({ date: tradingDate, open, high, low, close, volume })) : null
    },
    // Closes for a valuation day, from the collected files only. The session is the last S&P 500 bar on or before `date`;
    // until the index shows that the day is over (a bar of it, or a next session later than it) the answer is pending.
    async closesOn(date, symbols) {
      const prices = new Map()
      const index = await load('^GSPC', true)
      const bars = index.raw ?? []
      const session = bars.findLast(bar => bar.tradingDate <= date)?.tradingDate ?? null
      let covered = bars.length > 0 && bars.at(-1).tradingDate >= date
      if (!covered && session) {
        // Not a session day itself (a US holiday): covered once the next scheduled close lies after it.
        const next = JSON.parse(await readFile(join(root, 'indices', '^GSPC.json'), 'utf8')).snapshot.nextSessionClose
        covered = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(Date.parse(next)) > date
      }
      if (!covered || !session) return { status: 'pending', session, prices }
      for (const symbol of symbols) {
        if (!tickerPattern.test(symbol)) continue
        const data = await load(symbol, false)
        if (!data.raw) continue
        if (data.raw.at(-1).tradingDate < session) return { status: 'pending', session, prices }
        const bar = data.raw.find(row => row.tradingDate === session)
        if (bar) prices.set(symbol, { close: bar.close, date: session })
      }
      return { status: 'ready', session, prices }
    },
    // Screener input: every collected stock/ETF (adjusted bars) and the S&P 500. Reads the cache only, never queues.
    async screenerSeries(sessions = 260) {
      const stocks = []
      let failed = 0
      for (const symbol of await cachedSymbols('stocks')) {
        const data = await read(symbol)
        if (!data.adjusted) { failed++; continue }
        stocks.push({ symbol, name: symbol, bars: asBars(data.adjusted.slice(-sessions)), staleAt: data.staleAt })
      }
      const index = await read('^GSPC', true)
      return { stocks, failed, index: index.raw ? asBars(index.raw.slice(-sessions)) : [] }
    },
    screenerSymbols: () => cachedSymbols('stocks'),
    async screenerVersion() {
      // Per file: a file rewritten in place does not change its folder's time.
      const files = (await Promise.all(['stocks', 'indices'].map(async folder => (await cachedSymbols(folder)).map(symbol => join(root, folder, symbol + '.json'))))).flat()
      const times = await Promise.all(files.map(file => stat(file).then(info => file + '@' + info.mtimeMs + ':' + info.size, () => file)))
      return times.join('|')
    },
    async index(symbol) {
      const result = await read(symbol, true)
      const { raw, adjusted, quote, ...state } = result
      return withHealthMetadata(quote ? { ...state, price: quote.close, change: quote.change, changePercent: quote.changePercent } : state,
        result[healthMetadata])
    },
    async history(symbol, period) {
      const result = await read(symbol, true)
      const { raw, observedAt, status, reason, tradingDate, collectedAt } = result
      const sessions = { '1D': 1, '1W': 5, '1M': 22, '3M': 66, '1Y': 252 }
      return withHealthMetadata({ asOf: observedAt ?? null, status, reason, tradingDate, collectedAt, data: raw?.slice(-sessions[period])
        .map(bar => ({ at: bar.tradingDate, value: bar.close })) ?? [] }, result[healthMetadata])
    },
    async stock(symbol) {
      const data = await stock(symbol)
      if (queue && tickerPattern.test(symbol) && data.status === 'unavailable' && data.reason === 'not-published') {
        const queued = await stat(join(queue, symbol)).catch(() => null)
        if (queued?.isFile()) return withHealthMetadata({ ...data, reason: 'collecting' }, data[healthMetadata])
      }
      return data
    },
    indexAnalysis: symbol => analysis(symbol, true),
    async request(symbol) {
      const data = await stock(symbol)
      if (!queue || !tickerPattern.test(symbol) ||
        (data.status !== 'stale' && !(data.status === 'unavailable' && data.reason === 'not-published'))) return data
      const reason = await enqueue(symbol)
      return withHealthMetadata({ ...data, reason }, data[healthMetadata])
    },
  }
}
