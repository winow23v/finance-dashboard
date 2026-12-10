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

test('trade memo and tags survive parsing, are trimmed and bounded, and old rows without them still load', async () => {
  const { parseTransactions, parseTags } = await import('./portfolio.ts')
  assert.deepEqual(parseTags('#저평가 #실적, 분할매수 #저평가'), ['저평가', '실적', '분할매수'])
  const base = tx('1', 'buy', '2026-01-02', 1, 100)
  const [plain, reviewed, bad] = parseTransactions([base, { ...base, id: '2', memo: '  실적 개선 기대  ', tags: ['#실적', 7, '저평가'] },
    { ...base, id: '3', memo: 42, tags: 'x' }])
  assert.equal('memo' in plain, false)
  assert.equal(reviewed.memo, '실적 개선 기대')
  assert.deepEqual(reviewed.tags, ['실적', '저평가'])
  assert.equal('memo' in bad || 'tags' in bad, false)
  assert.equal(parseTransactions([{ ...base, memo: 'x'.repeat(500) }])[0].memo.length, 120)
})

test('averaging-down and target price calculators', async () => {
  const { averageAfterBuy, targetPrice } = await import('./portfolio.ts')
  assert.equal(averageAfterBuy(10, 100, 10, 80), 90)
  assert.equal(averageAfterBuy(10, 100, 10, 80, 20), 91)
  assert.equal(averageAfterBuy(10, 100, 0, 80), null)
  assert.equal(targetPrice(90, 10), 99)
  assert.equal(targetPrice(0, 10), null)
  assert.equal(targetPrice(90, -100), null)
})

test('combined KRW view converts USD at the given rate and refuses to guess without one', async () => {
  const { combinedKrw, dayChangeByCurrency } = await import('./portfolio.ts')
  const totals = [
    { currency: 'KRW', costBasis: 1000, marketValue: 1100, unrealizedPnl: 100, realizedPnl: 0, returnPercent: 10, priced: 1, open: 1 },
    { currency: 'USD', costBasis: 10, marketValue: 12, unrealizedPnl: 2, realizedPnl: 0, returnPercent: 20, priced: 1, open: 1 },
  ]
  assert.deepEqual(combinedKrw(totals, 1400), { marketValue: 17900, costBasis: 15000, unrealizedPnl: 2900, returnPercent: 19.33333333, rate: 1400 })
  assert.equal(combinedKrw(totals, null), null)
  assert.equal(combinedKrw([totals[0]], null).marketValue, 1100)
  const valued = [{ key: 'a', currency: 'KRW', quantity: 3 }, { key: 'b', currency: 'KRW', quantity: 2 }, { key: 'c', currency: 'USD', quantity: 0 }]
  assert.deepEqual(dayChangeByCurrency(valued, { a: 10, b: null }), [{ currency: 'KRW', amount: 30, known: 1, open: 2 }])
})
