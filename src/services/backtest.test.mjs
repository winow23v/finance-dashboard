import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

// The service reads bars and the benchmark through other modules; here they are replaced by what the test sets on globalThis.
const stub = source => ({ shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) })
registerHooks({ resolve(specifier, context, next) {
  if (specifier === './stockHistoryCache') return stub('export const readKrxStockHistory = (...a) => globalThis.__bt.kr(...a); export const readUsStockHistory = (...a) => globalThis.__bt.us(...a)')
  if (specifier === './benchmarkHistory') return stub("export const benchmarkSeries = async () => ({ reason: 'owner-only' })")
  if (specifier === './memberTransport') return stub('export const memberDataEpoch = () => 1')
  if (specifier === './requestCache') return stub('export const onMemberDataReset = () => {}')
  if (specifier === './apiFinanceService') return stub('export const getJson = async () => globalThis.__bt.fx')
  if (specifier === './fxRates') return stub('export const historyCache = { load: (key, load) => load() }; export const historyPath = () => "fx"; export const parseHistory = value => value')
  if (specifier === './usOwnerData') return stub('export const usOwner = () => false')
  return next(specifier, context)
} })
const { runStockBacktest, unavailableMessage } = await import('./backtest.ts')

const dateOf = i => new Date(Date.UTC(2025, 0, 1) + i * 864e5).toISOString().slice(0, 10)
const closes = [...Array(150).fill(10_000), ...Array.from({ length: 150 }, (_, i) => 10_000 + (i + 1) * 40)]
const bars = (patch = {}) => closes.map((close, i) => ({ tradingDate: dateOf(i), open: close * 0.995, high: close * 1.01, low: close * 0.99, close: i === closes.length - 1 && patch.last ? patch.last : close, volume: 100_000 }))
const kr = (history, market = 'KOSDAQ') => async () => ({ name: '테스트', market, history: { completeness: 'complete', bars: history } })
const us = (history, completeness = 'complete') => async () => ({ status: 'available', history: { adjustment: 'total-return-adjusted', completeness, bars: history } })
const costs = { feeBuy: null, feeSell: null, slipBuy: null, slipSell: null, tax: { mode: 'none' } }
const settings = { strategy: 'uptrend', period: '1Y', capital: 1_000_000, costs, stopLossPercent: null, takeProfitPercent: null, maxHoldDays: null, entryMode: 'new', exitOnRelease: true, validationPercent: null, inWon: false }

test('a history with missing sessions is refused instead of being read as consecutive days', async () => {
  globalThis.__bt = { us: us(bars(), 'missing-observations') }
  const outcome = await runStockBacktest('US', 'AAA', settings)
  assert.deepEqual(outcome, { status: 'unavailable', reason: 'incomplete-history' })
  assert.match(unavailableMessage(outcome.reason), /빠진 거래일/)
  globalThis.__bt = { kr: async () => ({ name: '테스트', history: { completeness: 'missing-observations', bars: bars() } }) }
  assert.equal((await runStockBacktest('KR', '005930', settings)).reason, 'incomplete-history')
})

test('the same data is answered from the cache, and a corrected bar with the same dates and length is calculated again', async () => {
  globalThis.__bt = { us: us(bars()) }
  const first = await runStockBacktest('US', 'BBB', settings)
  assert.equal(first.status, 'ok')
  assert.equal(await runStockBacktest('US', 'BBB', settings), first, 'identical data and settings reuse the result')
  globalThis.__bt = { us: us(bars({ last: 9_000 })) }
  const corrected = await runStockBacktest('US', 'BBB', settings)
  assert.notEqual(corrected, first)
  assert.notEqual(corrected.result.metrics.finalEquity, first.result.metrics.finalEquity)
  globalThis.__bt = { us: us(bars()) }
  assert.deepEqual((await runStockBacktest('US', 'BBB', { ...settings, costs: { ...costs, feeBuy: 0.1 } })).result.params.feeBuyPercent, 0.1, 'other settings are another run')
})

test('Korean tax follows the listing board, and a product without an official schedule is reported as unapplied', async () => {
  const krBars = [...Array(150).fill(10_000), ...Array.from({ length: 150 }, (_, i) => 10_000 + (i + 1) * 40)].map((close, i) => ({ tradingDate: new Date(Date.UTC(2025, 6, 1) + i * 864e5).toISOString().slice(0, 10), open: close * 0.995, high: close * 1.01, low: close * 0.99, close, volume: 100_000 }))
  const auto = { ...settings, capital: 100_000_000, entryMode: 'met', maxHoldDays: 5, costs: { ...costs, tax: { mode: 'auto' } } }
  globalThis.__bt = { kr: kr(krBars, 'KOSDAQ') }
  const kosdaq = await runStockBacktest('KR', '000001', auto)
  assert.equal(kosdaq.assumptions.tax.kind, 'schedule')
  assert.equal(kosdaq.assumptions.tax.board, 'KOSDAQ')
  assert.equal(kosdaq.result.costs.tax, 'applied')
  assert.equal(kosdaq.assumptions.dividends, 'not-applied')
  assert.equal(kosdaq.assumptions.split, 'cut-at-break')
  globalThis.__bt = { kr: kr(krBars, 'ETF') }
  const fund = await runStockBacktest('KR', '000002', auto)
  assert.equal(fund.assumptions.tax.kind, 'unknown-board')
  assert.equal(fund.result.costs.tax, 'none')
  const manual = await runStockBacktest('KR', '000001', { ...auto, costs: { ...costs, tax: { mode: 'manual', percent: 0.3 } } })
  assert.equal(manual.assumptions.tax.kind, 'manual')
  assert.deepEqual(manual.result.params.taxSchedule, [{ from: '0000-01-01', percent: 0.3 }])
})

test('a dollar result is converted to won only when the rates cover the whole run, and the dividend basis is stated per source', async () => {
  const wonRequest = { ...settings, inWon: true }
  const dates = bars().map(bar => bar.tradingDate)
  const covering = dates.filter((_, i) => i % 7 === 0).map((date, i) => ({ observationDate: date, rate: 1300 + i }))
  globalThis.__bt = { us: us(bars()), fx: { points: covering } }
  const converted = await runStockBacktest('US', 'WON1', wonRequest)
  assert.equal(converted.won.status, 'ok')
  assert.equal(converted.won.summary.startRate <= converted.won.summary.finalRate, true)
  assert.equal(converted.won.curve.length, converted.result.curve.length)
  assert.equal(converted.assumptions.dividends, 'included-in-prices')
  globalThis.__bt = { us: us(bars()), fx: { points: covering.filter(point => point.observationDate > '2025-06-01') } }
  const late = await runStockBacktest('US', 'WON2', wonRequest)
  assert.deepEqual(late.won, { status: 'unavailable', reason: 'not-covered' })
  assert.equal(late.status, 'ok', 'the dollar result is still shown')
  globalThis.__bt = { us: async () => ({ status: 'available', history: { adjustment: 'split-adjusted', completeness: 'complete', bars: bars() } }), fx: { points: covering } }
  assert.equal((await runStockBacktest('US', 'WON3', settings)).assumptions.dividends, 'not-applied')
  const off = await runStockBacktest('US', 'WON1', settings)
  assert.equal(off.won, null)
})

test('a failed rate read is not kept with the result: the next run asks again, and rates are never stored in the run cache', async () => {
  const wonRequest = { ...settings, inWon: true }
  const dates = bars().map(bar => bar.tradingDate)
  const covering = dates.filter((_, i) => i % 7 === 0).map((date, i) => ({ observationDate: date, rate: 1300 + i }))
  globalThis.__bt = { us: us(bars()), fx: undefined }
  const failing = await runStockBacktest('US', 'FXFAIL', wonRequest)
  assert.equal(failing.won.status, 'unavailable')
  globalThis.__bt = { us: us(bars()), fx: { points: covering } }
  assert.equal((await runStockBacktest('US', 'FXFAIL', wonRequest)).won.status, 'ok', 'recovered rates are used on the repeat')
  globalThis.__bt = { us: us(bars()), fx: { points: covering.map(point => ({ ...point, rate: point.rate * 2 })) } }
  const changed = await runStockBacktest('US', 'FXFAIL', wonRequest)
  assert.equal(changed.won.summary.startRate, covering.filter(point => point.observationDate <= changed.result.curve[0].date).at(-1).rate * 2, 'refreshed rates are reflected')
})
