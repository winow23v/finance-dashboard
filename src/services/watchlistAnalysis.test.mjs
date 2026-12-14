import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { analyzeDailyHistory } from './technicalAnalysis.ts'
import { analysisSource, trendHistory, marketMoveHistory, usResponse } from './test-fixtures/corporateActions.mjs'
import { createRequestCache } from './requestCache.ts'
import { calculateTechnicalIndicators, ohlcvQuality } from './technicalIndicators.ts'
import { storeWatchlistAnalysis, summarizeWatchlistHistory } from './watchlistAnalysis.ts'

function response(count = 501, reason = null, date = '2026-11-25') {
  const bars = []
  for (const day = new Date(date + 'T00:00:00Z'); bars.length < count; day.setUTCDate(day.getUTCDate() - 1)) {
    if ([0, 6].includes(day.getUTCDay())) continue
    const close = 700 - bars.length
    bars.push({ tradingDate: day.toISOString().slice(0, 10), open: close,
      high: close + 1, low: close - 1, close, volume: 1000 })
  }
  bars.reverse()
  return { status: reason ? 'stale' : 'available', reason, analysisStatus: 'available',
    tradingDate: date, collectedAt: '2026-11-26T01:00:00Z', source: 'Yahoo Finance via yfinance',
    quote: { ...bars.at(-1), change: 1, changePercent: 0.14 },
    history: { currency: 'USD', timeZone: 'America/New_York', adjustment: 'total-return-adjusted',
      completeness: 'complete', bars } }
}

test('fresh and cached GOOGL histories calculate the same indicators with the actual bar date', () => {
  const expected = { date: '2026-11-25', trend: 'up', rsi: 100, aboveEma20: true, refreshFailure: null,
    quality: ohlcvQuality(response().history) }
  assert.deepEqual(summarizeWatchlistHistory(response()), expected)
  for (const reason of ['provider-error', 'rate-limited']) {
    assert.deepEqual(summarizeWatchlistHistory(response(501, reason)), { ...expected, refreshFailure: reason })
    assert.throws(() => summarizeWatchlistHistory({ status: 'unavailable', reason }), /provider request failed/)
  }
})

test('requires API analysis eligibility and at least 260 valid sessions; SMA 365 has its own warmup', () => {
  for (const data of [response(259), { ...response(), analysisStatus: 'insufficient-history' }]) {
    assert.equal(summarizeWatchlistHistory(data), null)
    assert.throws(() => summarizeWatchlistHistory({ ...data, status: 'stale', reason: 'provider-error' }))
  }
  const data = response(260, 'provider-error')
  assert.equal(summarizeWatchlistHistory(data).rsi, 100)
  assert.equal(calculateTechnicalIndicators(data.history).sma[365], null)
})

test('rejects duplicate or invalid OHLCV, incompatible price bases and conflicting dates', () => {
  const corruptions = [
    [data => { data.history.bars[1] = data.history.bars[0] }, true],
    [data => { data.history.bars[0].high = 1 }, true],
    [data => { data.history.bars[0].volume = 0.5 }, true],
    [data => { data.history.adjustment = 'unadjusted' }, false],
    [data => { data.history.completeness = 'missing-observations' }, true],
    [data => { data.tradingDate = '2026-11-27' }, false],
    [data => { data.quote.tradingDate = '2026-11-27' }, false],
  ]
  for (const [corrupt, hasQuality] of corruptions) {
    const data = response()
    corrupt(data)
    if (hasQuality) {
      const result = summarizeWatchlistHistory(data)
      assert.equal(result.quality.signalStatus, 'insufficient-data')
      assert.equal(result.trend, 'unavailable')
      assert.equal(result.rsi, null)
      assert.equal(result.aboveEma20, null)
      assert.equal(storeWatchlistAnalysis(summarizeWatchlistHistory({ ...data, status: 'stale', reason: 'rate-limited' })), false)
    } else {
      assert.equal(summarizeWatchlistHistory(data), null)
      assert.throws(() => summarizeWatchlistHistory({ ...data, status: 'stale', reason: 'rate-limited' }))
    }
  }
})

const apiBase = 'https://watchlist.example.invalid'
let server
let readUsStockHistory
let invalidateStockHistory
let getUsAnalysis
let getKrxAnalysis
let TechnicalSummary
let clearRateLimitCooldown
before(async () => {
  const original = process.env.VITE_API_BASE_URL
  process.env.VITE_API_BASE_URL = apiBase
  try {
    server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, ws: false, watch: null } })
    const historyCache = await server.ssrLoadModule('/src/services/stockHistoryCache.ts')
    readUsStockHistory = historyCache.readUsStockHistory
    invalidateStockHistory = historyCache.invalidateStockHistory
    const api = await server.ssrLoadModule('/src/services/apiFinanceService.ts')
    getUsAnalysis = api.getUsAnalysis
    getKrxAnalysis = api.getKrxAnalysis
    clearRateLimitCooldown = (await server.ssrLoadModule('/src/services/memberTransport.ts')).clearRateLimitCooldown
    TechnicalSummary = (await server.ssrLoadModule('/src/components/TechnicalSummary.tsx')).TechnicalSummary
  } finally {
    if (original === undefined) delete process.env.VITE_API_BASE_URL
    else process.env.VITE_API_BASE_URL = original
  }
})
after(async () => { await server?.close() })

test('rendered detail and watchlist share the small-action and old-crash warning and clean input interval', () => {
  for (const history of [trendHistory({ factor: 1.1 }), marketMoveHistory()]) {
    const source = { ...analysisSource, market: history.currency === 'USD' ? 'US' : 'KR' }
    const detail = analyzeDailyHistory(history, source)
    const summary = summarizeWatchlistHistory(history.currency === 'USD' ? usResponse(history)
      : { reason: null, quote: history.bars.at(-1), history })
    const html = renderToStaticMarkup(createElement(TechnicalSummary, { analysis: detail, history }))
    assert.deepEqual(detail.quality, summary.quality)
    assert.ok(html.includes(summary.quality.analysisFrom))
    assert.ok(html.includes('경계를 넘는 지표와 자료가 부족한 지표는 N/A'))
    assert.ok(html.includes('지표 입력 구간'))
    assert.ok(!html.includes('지표·추세·가격 구간·위험 신호 N/A.'), 'usable suffix must not be labeled globally unavailable')
  }
})

test('rendered coverage counts calculated indicators and explains withheld values without a negative shortfall', () => {
  const history = trendHistory({ count: 60 })
  const render = aligned => renderToStaticMarkup(createElement(TechnicalSummary, {
    history, analysis: analyzeDailyHistory(history, { ...analysisSource, aligned }),
  }))
  const html = render(true)
  assert.match(html, /확보 60봉 · 4\/9개 산출/)
  assert.match(html, /거래량 50일 평균<\/span><span>데이터 부족 · 거래량 조정 기준 미확인/)
  assert.match(html, /EMA 100<\/span><span>데이터 부족 · 필요 100봉 · 부족 40봉/)
  assert.doesNotMatch(html, /부족 (?:-|0봉)/)
  const blocked = render(false)
  assert.match(blocked, /확보 60봉 · 0\/9개 산출/)
  assert.match(blocked, /EMA 20<\/span><span>데이터 부족 · 기준일 불일치/)
  assert.doesNotMatch(blocked, /data-ready="true"/)
})

test('API parsing retains verified corporate-action and volume evidence and rejects malformed evidence', async t => {
  const data = response()
  data.history.corporateActions = { status: 'verified', from: data.history.bars[0].tradingDate,
    through: data.quote.tradingDate, source: { providerId: 'synthetic-only', url: 'https://example.invalid/actions' },
    events: [{ type: 'split', exDate: data.history.bars[300].tradingDate }] }
  data.history.volumeAdjustment = 'split-adjusted'
  data.history.volumeAdjustmentVerification = 'verified'
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(data))
  const parsed = await getUsAnalysis('GOOGL', new AbortController().signal)
  assert.deepEqual(parsed.history.corporateActions, data.history.corporateActions)
  assert.equal(parsed.history.volumeAdjustment, 'split-adjusted')
  assert.equal(parsed.history.volumeAdjustmentVerification, 'verified')
  for (const mutate of [
    value => { value.history.corporateActions.status = 'unverified' },
    value => { value.history.corporateActions.source.url = 'javascript:alert(1)' },
    value => { value.history.corporateActions.events[0].type = 'arbitrary' },
    value => { value.history.corporateActions.events[0].exDate = '2000-01-01' },
    value => { value.history.volumeAdjustment = 'probably' },
    value => { value.history.volumeAdjustmentVerification = 'probably' },
    value => { value.history.corporateActions.from = '1'; value.history.corporateActions.through = '9' },
    value => { value.history.corporateActions.events[0].exDate += 'T00:00:00Z' },
    value => { value.history.corporateActions.from = '2025-02-31' },
  ]) {
    const invalid = structuredClone(data)
    mutate(invalid)
    fetch.mock.mockImplementation(async () => Response.json(invalid))
    await assert.rejects(getUsAnalysis('GOOGL', new AbortController().signal), /Invalid US stock history/)
  }
})

test('KRX evidence uses strict session dates and preserves valid coverage through parsing', async t => {
  const history = response(320).history
  history.currency = 'KRW'
  history.timeZone = 'Asia/Seoul'
  history.adjustment = 'unadjusted'
  history.corporateActions = { status: 'verified', from: history.bars[0].tradingDate,
    through: history.bars.at(-1).tradingDate, source: { providerId: 'synthetic', url: 'https://example.invalid/actions' }, events: [] }
  const data = { symbol: '005930', name: 'Synthetic only', market: 'KOSPI', source: 'KRX OPEN API', quote: null,
    reason: null, latestDate: history.bars.at(-1).tradingDate, collectedAt: null, stoppedAt: null, stoppedReason: null, history }
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(data))
  assert.deepEqual((await getKrxAnalysis('005930', new AbortController().signal)).history.corporateActions, history.corporateActions)
  for (const [from, through] of [['1', '9'], ['2026-02-31', '2026-11-25'], ['2026-01-01T00:00:00Z', '2026-11-25']]) {
    const invalid = structuredClone(data)
    invalid.history.corporateActions.from = from
    invalid.history.corporateActions.through = through
    fetch.mock.mockImplementation(async () => Response.json(invalid))
    await assert.rejects(getKrxAnalysis('005930', new AbortController().signal), /Invalid KRX history/)
  }
})

test('sample ETP search and history use the same product, without adding funds to the stock catalog', async t => {
  const { sampleResponse, krStocks } = await server.ssrLoadModule('/src/mocks/sampleApi.ts')
  const { searchKrxListings } = await server.ssrLoadModule('/src/services/krxSearch.ts')
  t.mock.method(globalThis, 'fetch', async url => sampleResponse(String(url), 'GET'))
  const { signal } = new AbortController()
  for (const [market, symbol, count] of [['ETF', '0184E0', 400], ['ETN', '580074', 60]]) {
    const results = await searchKrxListings(symbol.toLowerCase(), 'ALL', signal)
    assert.equal(results.failed, false)
    assert.deepEqual(results.entries.map(row => row.href), ['/stock/kr/' + symbol])
    assert.equal((await searchKrxListings(symbol, 'STOCK', signal)).entries.length, 0)
    const detail = await getKrxAnalysis(symbol, signal)
    assert.equal(detail.market, market)
    assert.equal(detail.history.bars.length, count)
    assert.ok(detail.details[market === 'ETF' ? 'nav' : 'indicativeValue'] > 0)
    assert.ok(!krStocks.some(row => row.symbol === symbol))
  }
  assert.equal(sampleResponse('/api/v1/watchlist', 'POST').status, 204)
  assert.equal(sampleResponse('/api/v1/watchlist/KR/XKRX/0184E0', 'DELETE').status, 204)
})

test('watchlist retries degraded history, rejects transport and HTTP failures, and caches recovered data', async t => {
  const cache = createRequestCache(64, 5 * 60_000)
  const symbol = 'GOOGL'
  const openSummary = () => cache.load(symbol,
    async () => summarizeWatchlistHistory(await readUsStockHistory(symbol)), storeWatchlistAnalysis)
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(response(501, 'provider-error')))

  const [previous, concurrent] = await Promise.all([openSummary(), openSummary()])
  assert.equal(previous.date, '2026-11-25')
  assert.equal(previous.refreshFailure, 'provider-error')
  assert.equal(concurrent, previous)
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(fetch.mock.calls[0].arguments[0], apiBase + '/api/v1/market/us/stocks/GOOGL/history')
  assert.equal(cache.read(symbol), undefined)

  fetch.mock.mockImplementation(async () => { throw new TypeError('Network error') })
  await assert.rejects(openSummary(), /Network error/)
  fetch.mock.mockImplementation(async () => Response.json(response(501, 'rate-limited'), { status: 429 }))
  await assert.rejects(openSummary(), /Finance API request failed: 429/)
  assert.equal(cache.read(symbol), undefined)
  // The refused answer starts a cool-down: the next read is refused locally, without a request.
  const before = fetch.mock.callCount()
  await assert.rejects(openSummary(), /Finance API request failed: 429/)
  assert.equal(fetch.mock.callCount(), before, 'no request while Retry-After is running')
  clearRateLimitCooldown()

  fetch.mock.mockImplementation(async () => Response.json(response(502, null, '2026-11-27')))
  const recovered = await openSummary()
  assert.equal(recovered.date, '2026-11-27')
  assert.equal(recovered.refreshFailure, null)
  assert.equal(await openSummary(), recovered)
  assert.equal(fetch.mock.callCount(), 4)

  invalidateStockHistory('US', symbol)
  await readUsStockHistory(symbol)
  assert.equal(fetch.mock.callCount(), 5)
})
