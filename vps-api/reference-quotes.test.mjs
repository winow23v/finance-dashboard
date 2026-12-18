import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createReferenceQuotes } from './reference-quotes-provider.mjs'

const json = body => ({ ok: true, status: 200, text: async () => JSON.stringify(body) })
const gold = { XAU: { symbol: 'XAU', price: 3691.9, updatedAt: '2026-12-18T00:13:38Z' }, XAG: { symbol: 'XAG', currency: 'USD', price: 43.3, updatedAt: '2026-12-18T00:13:37Z' } }
const upbit = [{ market: 'KRW-BTC', trade_price: 130_000_000, signed_change_rate: 0.0123, trade_timestamp: 1_797_000_000_000 }, { market: 'KRW-ETH', trade_price: 0, signed_change_rate: 0, trade_timestamp: 1 }]
const hyper = [{ universe: [{ name: 'xyz:NVDA' }, { name: 'xyz:TSLA', isDelisted: true }], }, [{ markPx: '180.5', prevDayPx: '177' }, { markPx: '400', prevDayPx: '390' }]]
let calls, now, failing
const upstream = async (url, init) => {
  calls.push(String(url))
  if (failing) return { ok: false, status: 503, text: async () => '' }
  if (String(url).includes('gold-api')) return json(gold[String(url).split('/').pop()])
  if (String(url).includes('upbit')) return json(upbit)
  assert.equal(init.method, 'POST')
  return json(hyper)
}
const make = env => createReferenceQuotes({ fetchImpl: upstream, clock: () => now, env })
const reset = () => { calls = []; now = Date.parse('2026-12-18T00:14:00Z'); failing = false }

test('every group is off without its flag, and members never receive an unconfirmed source', async () => {
  reset()
  assert.deepEqual((await make({}).read({ owner: true })).groups, [])
  const all = make({ FINANCE_REFERENCE_METALS: '1', FINANCE_REFERENCE_CRYPTO: '1', FINANCE_REFERENCE_OFFHOURS: '1' })
  assert.deepEqual((await all.read({ owner: false })).groups.map(group => group.id), ['metals'])
  assert.deepEqual((await all.read({ owner: true })).groups.map(group => group.id), ['metals', 'crypto', 'offHours'])
})

test('rows are validated; a rejected or delisted row is dropped, never filled in', async () => {
  reset()
  const { groups } = await make({ FINANCE_REFERENCE_METALS: '1', FINANCE_REFERENCE_CRYPTO: '1', FINANCE_REFERENCE_OFFHOURS: '1' }).read({ owner: true })
  const by = Object.fromEntries(groups.map(group => [group.id, group]))
  assert.deepEqual(by.metals.rows.map(row => [row.symbol, row.price, row.unit]), [['XAU', 3691.9, 'troy-oz'], ['XAG', 43.3, 'troy-oz']])
  assert.deepEqual(by.crypto.rows.map(row => [row.symbol, row.price, +row.changePercent.toFixed(2)]), [['KRW-BTC', 130_000_000, 1.23]])
  assert.deepEqual(by.offHours.rows.map(row => [row.symbol, row.price]), [['xyz:NVDA', 180.5]])
})

test('requests share one upstream call per ttl, and a failure serves the last good value as stale, then nothing', async () => {
  reset()
  const quotes = make({ FINANCE_REFERENCE_CRYPTO: '1' })
  await Promise.all([quotes.read({ owner: true }), quotes.read({ owner: true }), quotes.read({ owner: true })])
  assert.equal(calls.length, 1)
  now += 20_000
  await quotes.read({ owner: true })
  assert.equal(calls.length, 1, 'inside the ttl: cached')
  failing = true
  now += 45_000
  const stale = (await quotes.read({ owner: true })).groups[0]
  assert.equal(calls.length, 2)
  assert.deepEqual([stale.status, stale.rows.length], ['stale', 1])
  await quotes.read({ owner: true })
  assert.equal(calls.length, 2, 'backing off after a failure')
  now += 11 * 60_000
  assert.deepEqual((await quotes.read({ owner: true })).groups.map(group => [group.status, group.rows.length]), [['unavailable', 0]])
})

test('a value older than its ttl is stale as soon as the refresh fails, and a non-USD metal is refused', async () => {
  reset()
  const quotes = make({ FINANCE_REFERENCE_CRYPTO: '1' })
  assert.equal((await quotes.read({ owner: true })).groups[0].status, 'live')
  failing = true
  now += 31_000
  assert.equal((await quotes.read({ owner: true })).groups[0].status, 'stale')
  gold.XAU.currency = 'EUR'
  assert.deepEqual((await make({ FINANCE_REFERENCE_METALS: '1' }).read({ owner: false })).groups.map(group => [group.status, group.rows.length]), [['unavailable', 0]])
  delete gold.XAU.currency
})
