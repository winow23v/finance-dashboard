// The server's own wiring of the auto-trading runner to the collected bars (the runner's tests inject `load`, so they cannot see it).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildApp } from './server.mjs'

const account = '00000000-0000-4000-8000-00000000000a'
const days = Array.from({ length: 130 }, (_, i) => new Date(Date.UTC(2026, 7, 1) + i * 864e5).toISOString().slice(0, 10))
const bars = price => days.map(tradingDate => ({ tradingDate, open: price, high: price * 1.01, low: price * 0.99, close: price, volume: 1000 }))

/** Starts an account that has one planned buy and answers what the first pass booked and recorded. */
async function firstPass(t, market, providers) {
  const order = { id: '00000000-0000-4000-8000-00000000000b', symbol: market === 'KR' ? '005930' : 'AAPL', side: 'buy', signal_date: days.at(-2), budget: 1000 }
  const row = { id: account, market, mode: 'paper', status: 'running', strategies: ['uptrend'], symbols: [order.symbol], entryMode: 'new', cash: 10_000,
    maxPositions: 1, maxPerSymbol: 1000, feeBuyPercent: 0, slipBuyPercent: 0, slipSellPercent: 0, positions: [], planned: [order] }
  const fills = []
  let recorded
  const done = new Promise(resolve => { recorded = resolve })
  const membership = {
    verify: () => ({ id: 'owner' }), read: () => ({ status: 'approved' }), isAdmin: () => true,
    autotrade: async (operation, args) => {
      if (operation === 'active') return [row]
      if (operation === 'fill') { fills.push(args.fill); return { order: { status: 'filled' } } }
      if (operation === 'plan' && args.run) recorded(args.run)
      if (operation === 'control') return { account: { id: account } }
      return { declined: [] }
    },
  }
  const app = await buildApp({ logger: false, membership, autoTradeEnabled: true, ...providers })
  t.after(() => app.close())
  const started = await app.inject({ method: 'POST', url: `/api/v1/autotrade/accounts/${account}/start`, headers: { authorization: 'Bearer test.ok.token' } })
  assert.equal(started.statusCode, 200)
  return { run: await done, fills }
}

const krx = reason => ({
  screenerSeries: async () => ({ stocks: [] }), screenerVersion: async () => 'v',
  stockHistory: async () => ({ name: '삼성전자', market: 'KOSPI', reason, stoppedReason: null, coverage: {}, history: { completeness: 'complete', bars: bars(100) } }),
})

// KRX publishes a session the next morning at the earliest, so these are the normal states, not failures.
for (const reason of [null, 'weekend', 'before-collection', 'not-published']) {
  test(`KR: collected bars are used when the collector says ${reason}`, async t => {
    const { fills } = await firstPass(t, 'KR', { memberKrx: krx(reason) })
    assert.equal(fills.length, 1)
  })
}

for (const reason of ['provider-error', 'provider-not-configured']) {
  test(`KR: ${reason} books nothing and says so`, async t => {
    const { fills, run } = await firstPass(t, 'KR', { memberKrx: krx(reason) })
    assert.equal(fills.length, 0)
    assert.ok(run.notes.includes('FILL_DATA_UNAVAILABLE'))
  })
}

test('US: the server passes the unadjusted session prices through to the fill', async t => {
  const { fills } = await firstPass(t, 'US', { memberUs: {
    screenerSeries: async () => ({ stocks: [], failed: 0, index: [] }), screenerVersion: async () => 'v',
    stock: async () => ({ status: 'available', reason: null, history: { completeness: 'complete', bars: bars(90) } }),
    executionBars: async () => bars(100).map(({ tradingDate, ...bar }) => ({ date: tradingDate, ...bar })),
  } })
  assert.deepEqual(fills.map(fill => fill.price), [100])
})
