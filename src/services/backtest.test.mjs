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
  if (specifier === './usOwnerData') return stub('export const usOwner = () => false')
  return next(specifier, context)
} })
const { runStockBacktest, unavailableMessage } = await import('./backtest.ts')

const dateOf = i => new Date(Date.UTC(2025, 0, 1) + i * 864e5).toISOString().slice(0, 10)
const closes = [...Array(150).fill(10_000), ...Array.from({ length: 150 }, (_, i) => 10_000 + (i + 1) * 40)]
const bars = (patch = {}) => closes.map((close, i) => ({ tradingDate: dateOf(i), open: close * 0.995, high: close * 1.01, low: close * 0.99, close: i === closes.length - 1 && patch.last ? patch.last : close, volume: 100_000 }))
const us = (history, completeness = 'complete') => async () => ({ status: 'available', history: { adjustment: 'total-return-adjusted', completeness, bars: history } })
const settings = { strategy: 'uptrend', period: '1Y', capital: 1_000_000, feePercent: 0, taxPercent: 0, slippagePercent: 0 }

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
  assert.deepEqual((await runStockBacktest('US', 'BBB', { ...settings, feePercent: 0.1 })).result.params.feePercent, 0.1, 'other settings are another run')
})
