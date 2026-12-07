import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildHoldings, totalsByCurrency, valueHoldings } from './portfolio.ts'

const tx = (id, side, date, quantity, price, fee = 0, symbol = '005930') =>
  ({ id, market: 'KR', exchange: 'XKRX', symbol, side, date, quantity, price, fee, currency: 'KRW' })

test('moving-average cost, realized and unrealized P&L', () => {
  const { holdings, errors } = buildHoldings([tx('1', 'buy', '2026-01-02', 10, 100, 10), tx('2', 'buy', '2026-02-02', 10, 120), tx('3', 'sell', '2026-03-02', 5, 150, 5)])
  assert.deepEqual(errors, [])
  const [h] = holdings
  // cost 1010 + 1200 = 2210 over 20 shares -> 110.5 average; selling 5 realizes 5*150 - 5 - 552.5 = 192.5
  assert.equal(h.quantity, 15)
  assert.equal(h.averageCost, 110.5)
  assert.equal(h.realizedPnl, 192.5)
  assert.equal(h.costBasis, 1657.5)
  const [valued] = valueHoldings(holdings, { [h.key]: 130 })
  assert.equal(valued.marketValue, 1950)
  assert.equal(valued.unrealizedPnl, 292.5)
  assert.equal(valued.returnPercent, 17.64705882)
})

test('oversells and invalid rows are reported and ignored, never producing negative holdings', () => {
  const { holdings, errors } = buildHoldings([tx('1', 'buy', '2026-01-02', 5, 100), tx('2', 'sell', '2026-01-03', 6, 100), tx('3', 'buy', '2026-01-04', -1, 100)])
  assert.deepEqual(errors, [{ id: '2', reason: 'oversell' }, { id: '3', reason: 'invalid' }])
  assert.equal(holdings[0].quantity, 5)
})

test('fully closed positions keep realized profit, have no cost basis, and totals keep currencies separate and skip unpriced positions', () => {
  const us = { id: 'u', market: 'US', exchange: 'XNAS', symbol: 'AAPL', side: 'buy', date: '2026-01-02', quantity: 2, price: 200, fee: 0, currency: 'USD' }
  const { holdings } = buildHoldings([tx('1', 'buy', '2026-01-02', 4, 100), tx('2', 'sell', '2026-01-05', 4, 110), us, tx('4', 'buy', '2026-01-06', 1, 50, 0, '000660')])
  const valued = valueHoldings(holdings, { 'US:XNAS:AAPL': 210 })
  const totals = totalsByCurrency(valued)
  const krw = totals.find(total => total.currency === 'KRW')
  assert.equal(krw.realizedPnl, 40)
  assert.equal(krw.open, 1)
  assert.equal(krw.priced, 0)
  assert.equal(krw.marketValue, 0)
  const usd = totals.find(total => total.currency === 'USD')
  assert.equal(usd.unrealizedPnl, 20)
  assert.equal(usd.returnPercent, 5)
})
