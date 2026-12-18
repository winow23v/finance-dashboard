import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server, api, autoMessage, AutoTradeError, parseAccount, summaryOf
before(async () => {
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, ws: false, watch: null } })
  api = await server.ssrLoadModule('/src/services/autotradeApi.ts');
  ({ autoMessage, AutoTradeError, parseAccount, summaryOf } = api)
})
after(() => server.close())

const account = (extra = {}) => ({ id: 'a', name: 'n', market: 'US', mode: 'dry_run', status: 'paused', strategies: ['uptrend'], symbols: null, initialCash: 10_000, cash: 10_000,
  maxPerSymbol: 5000, maxPositions: 3, stopLossPercent: null, takeProfitPercent: 10, maxHoldDays: null, exitOnRelease: true, entryMode: 'new', stopReason: null, lastRun: null,
  positions: [], orders: [], valuations: [], ...extra })

test('an account is read as the server stored it, and a malformed one is refused', () => {
  const parsed = parseAccount(account())
  assert.equal(parsed.currency, 'USD')
  assert.equal(parsed.takeProfitPercent, 10)
  assert.equal(parsed.stopLossPercent, null)
  assert.throws(() => parseAccount(account({ mode: 'live' })))
  assert.throws(() => parseAccount(account({ cash: '10' })))
  assert.throws(() => parseAccount({ ...account(), orders: [{ id: 'x' }] }))
})

test('the total is the stored valuation only while it still matches the cash, otherwise the cost basis (and says so)', () => {
  const base = parseAccount(account({ cash: 4000, positions: [{ symbol: 'A', quantity: 10, avgPrice: 600, cost: 6000, entryDate: '2026-12-10' }] }))
  assert.deepEqual([summaryOf(base).total, summaryOf(base).basis], [10_000, '취득가'])
  const valued = parseAccount(account({ cash: 4000, positions: [{ symbol: 'A', quantity: 10, avgPrice: 600, cost: 6000, entryDate: '2026-12-10' }],
    valuations: [{ day: '2026-12-16', cash: 4000, positionsValue: 7000, equity: 11_000 }] }))
  assert.equal(summaryOf(valued).total, 11_000)
  assert.equal(summaryOf(valued).basis, '2026-12-16 종가')
  assert.equal(Math.round(summaryOf(valued).returnPercent), 10)
  const moved = parseAccount(account({ cash: 3000, valuations: [{ day: '2026-12-16', cash: 4000, positionsValue: 0, equity: 4000 }] }))
  assert.equal(summaryOf(moved).basis, '취득가')
})

test('refusals read as plain Korean sentences, an unknown one as a generic retry', () => {
  assert.match(autoMessage(new AutoTradeError('AUTOTRADE_DISABLED')), /AUTOTRADE_ENABLED/)
  assert.match(autoMessage(new AutoTradeError('SOMETHING_NEW')), /다시 시도/)
  assert.match(autoMessage(new Error('x')), /다시 시도/)
})
