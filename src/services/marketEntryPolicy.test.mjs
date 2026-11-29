import test from 'node:test'
import assert from 'node:assert/strict'
import { canReuseMarketEntry } from './marketEntryPolicy.ts'
import { resolveIndexSnapshot } from './indexSnapshot.ts'

test('reuse is bounded and cannot suppress manual refresh or retries', () => {
  const entry = { revision: 2, checkedAt: 100_000, failed: false }
  assert.equal(canReuseMarketEntry(undefined, 2, 100_000), false)
  assert.equal(canReuseMarketEntry(entry, 2, 129_999), true)
  assert.equal(canReuseMarketEntry(entry, 2, 130_000), false)
  assert.equal(canReuseMarketEntry(entry, 3, 100_001), false)
  assert.equal(canReuseMarketEntry({ ...entry, failed: true }, 2, 100_001), false)
  assert.equal(canReuseMarketEntry(entry, 2, 99_999), false)
})

test('a successful response with incomplete market data must be checked again on reentry', () => {
  const entry = { revision: 2, checkedAt: 100_000, failed: false, incomplete: true }
  assert.equal(canReuseMarketEntry(entry, 2, 100_001), false)
})

const indexPrice = (id, market = 'KR', values = {}) => ({
  id, market, symbol: id, name: id, status: 'available', price: 100,
  change: 2, changePercent: 2.04, tradingDate: '2026-11-26',
  observedAt: '2026-11-26T06:30:00Z', collectedAt: '2026-11-26T07:00:00Z', source: 'MOCK',
  ...values,
})
const unavailableIndex = (id, reason, identity = {}) => ({
  id, market: 'KR', symbol: id, name: id, status: 'unavailable', reason,
  price: null, change: null, changePercent: null, tradingDate: null,
  observedAt: null, collectedAt: null, source: null, ...identity,
})

test('all-price-missing mixed index responses retain exact prior data and their own reasons', () => {
  const prior = [indexPrice('a'), indexPrice('b', 'KR', { price: 200 }), indexPrice('c')]
  const response = [
    unavailableIndex('a', 'not-published'), unavailableIndex('b', 'provider-error'), unavailableIndex('c', 'rate-limited'),
  ]
  const { display, valid, restored } = resolveIndexSnapshot(response, prior)
  assert.equal(restored, true)
  assert.deepEqual(display, prior.map((quote, i) => ({ ...quote, status: 'stale', reason: response[i].reason })))
  assert.deepEqual(valid, prior)
})

test('restores only the same index, market and symbol, keeps good data, and replaces it on recovery', () => {
  const prior = [indexPrice('a'), indexPrice('b'), indexPrice('c'), indexPrice('d')]
  const fresh = indexPrice('a', 'KR', { price: 180, tradingDate: '2026-11-27' })
  const unmatched = [
    unavailableIndex('b', 'provider-error', { market: 'US' }),
    unavailableIndex('c', 'provider-error', { symbol: 'other' }),
    unavailableIndex('e', 'not-published'),
  ]
  const result = resolveIndexSnapshot([fresh, ...unmatched, unavailableIndex('d', 'provider-error')], prior)
  assert.deepEqual(result.display.slice(0, 4), [fresh, ...unmatched])
  assert.equal(result.display[4].price, 100)
  assert.deepEqual(result.valid, [fresh, ...prior.slice(1)])
  const recovered = indexPrice('d', 'KR', { price: 175, tradingDate: '2026-11-27' })
  assert.equal(resolveIndexSnapshot([recovered], result.valid).display[0], recovered)
  assert.deepEqual(resolveIndexSnapshot(unmatched, null), { display: unmatched, valid: null, restored: false })
})

test('a request failure preserves the prior display scope and keeps historical values untouched', () => {
  const prior = [indexPrice('a'), indexPrice('b'), indexPrice('c')]
  const absent = unavailableIndex('c', 'no-observation')
  for (const response of [
    [unavailableIndex('a', 'not-published'), unavailableIndex('b', 'provider-error'), absent],
    [unavailableIndex('a', 'provider-error'), unavailableIndex('b', 'rate-limited'), absent],
  ]) {
    const mixed = resolveIndexSnapshot(response, prior)
    const failed = resolveIndexSnapshot(null, mixed.valid, mixed.display)
    assert.deepEqual(failed.valid, prior)
    assert.deepEqual(failed.display, [
      { ...prior[0], status: 'stale', reason: null },
      { ...prior[1], status: 'stale', reason: null },
      absent,
    ])
    assert.equal(failed.restored, true)
  }
})

test('empty snapshots retain only previously visible prices and can recover on the next request', () => {
  const prior = [indexPrice('a'), indexPrice('b')]
  const absent = unavailableIndex('b', 'no-observation')
  const empty = resolveIndexSnapshot([], prior, [prior[0], absent])
  assert.deepEqual(empty.display, [{ ...prior[0], status: 'stale', reason: null }, absent])
  assert.deepEqual(empty.valid, prior)
  assert.equal(empty.restored, true)
  assert.deepEqual(resolveIndexSnapshot([], null, null), { display: [], valid: null, restored: false })
  const fresh = indexPrice('a', 'KR', { price: 190, tradingDate: '2026-11-27' })
  const recovered = resolveIndexSnapshot([fresh], empty.valid, empty.display)
  assert.equal(recovered.display[0], fresh)
  assert.equal(recovered.valid[0], fresh)
  assert.equal(recovered.restored, false)
})

test('an older observation never replaces the latest stored snapshot', () => {
  const latest = indexPrice('a', 'KR', { tradingDate: '2026-11-27', price: 190 })
  const older = indexPrice('a')
  const result = resolveIndexSnapshot([older], [latest], [latest])
  assert.equal(result.valid[0], latest)
})
