import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allocation, assetShares, buildHoldings, combinedKrw, displayShares, displayWeights, krwPositions, paperSummary, rateOn, totalsByCurrency, valuationCoverage, valueHoldings } from './portfolio.ts'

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
    { currency: 'KRW', openCost: 1000, costBasis: 1000, marketValue: 1100, unrealizedPnl: 100, realizedPnl: 0, returnPercent: 10, priced: 1, open: 1 },
    { currency: 'USD', openCost: 10, costBasis: 10, marketValue: 12, unrealizedPnl: 2, realizedPnl: 0, returnPercent: 20, priced: 1, open: 1 },
  ]
  assert.deepEqual(combinedKrw(totals, 1400), { openCost: 15000, marketValue: 17900, costBasis: 15000, unrealizedPnl: 2900, returnPercent: 19.33333333, rate: 1400 })
  assert.equal(combinedKrw(totals, null), null)
  assert.equal(combinedKrw([totals[0]], null).marketValue, 1100)
  const valued = [{ key: 'a', currency: 'KRW', quantity: 3 }, { key: 'b', currency: 'KRW', quantity: 2 }, { key: 'c', currency: 'USD', quantity: 0 }]
  assert.deepEqual(dayChangeByCurrency(valued, { a: 10, b: null }), [{ currency: 'KRW', amount: 30, known: 1, open: 2 }])
})

test('practice account pays for US trades from the KRW seed and counts the FX move once', () => {
  const us = (id, side, date, quantity, price, fee = 0) =>
    ({ id, market: 'US', exchange: 'XNAS', symbol: 'AAPL', side, date, quantity, price, fee, currency: 'USD' })
  const rates = [{ observationDate: '2026-01-02', rate: 1000 }, { observationDate: '2026-02-02', rate: 1100 }]
  const trades = [us('1', 'buy', '2026-01-03', 10, 100), us('2', 'sell', '2026-02-02', 5, 120)]
  const { holdings } = buildHoldings(trades)
  const valued = valueHoldings(holdings, { [holdings[0].key]: 130 })
  const result = paperSummary(trades, 10_000_000, valued, rates, 1200)
  // cash 10,000,000 - 1,000,000 + 660,000; 5 shares * 130 * 1200 = 780,000
  assert.equal(result.cash, 9_660_000)
  assert.equal(result.total, 10_440_000)
  assert.equal(result.pnl, 440_000)
  assert.equal(result.returnPercent, 4.4)
})

test('practice account reports no P&L when a price, a rate or a trade-date rate is missing', () => {
  const trades = [{ id: '1', market: 'US', exchange: 'XNAS', symbol: 'AAPL', side: 'buy', date: '2026-03-01', quantity: 1, price: 100, fee: 0, currency: 'USD' }]
  const { holdings } = buildHoldings(trades)
  const priced = valueHoldings(holdings, { [holdings[0].key]: 100 })
  const rates = [{ observationDate: '2026-02-27', rate: 1000 }]
  assert.equal(paperSummary(trades, 1_000_000, valueHoldings(holdings, {}), rates, 1000).pnl, null)
  assert.equal(paperSummary(trades, 1_000_000, priced, rates, null).pnl, null)
  assert.equal(paperSummary(trades, 1_000_000, priced, [], 1000).cash, null)
  assert.equal(rateOn(rates, '2026-03-01'), 1000)
  assert.equal(rateOn(rates, '2026-02-26'), null)
  assert.equal(rateOn(rates, '2026-04-01'), null)
})

test('practice account with KRW buy, partial sell and fees stays on the KRW ledger', () => {
  const trades = [tx('1', 'buy', '2026-01-02', 10, 100, 10), tx('2', 'sell', '2026-02-02', 4, 150, 6)]
  const { holdings } = buildHoldings(trades)
  const result = paperSummary(trades, 10_000, valueHoldings(holdings, { [holdings[0].key]: 120 }), [], null)
  assert.equal(result.cash, 9_584)
  assert.equal(result.total, 10_304)
  assert.equal(result.pnl, 304)
})

// Regression for the paper-account consistency report: every figure comes from one ledger and one price snapshot.
const kr = (id, side, quantity, price, extra = {}) => ({ id, market: 'KR', exchange: 'XKRX', symbol: '263860', side, date: '2026-12-01', quantity, price, fee: 0, currency: 'KRW', ...extra })
const us = (id, quantity, price) => ({ id, market: 'US', exchange: 'XNAS', symbol: 'AAPL', side: 'buy', date: '2026-12-01', quantity, price, fee: 0, currency: 'USD' })
const rates = [{ observationDate: '2026-12-01', rate: 1400 }]
function account(ledger, prices, rate = 1400, seed = 10_000_000) {
  const { holdings, errors, applied } = buildHoldings(ledger)
  const valued = valueHoldings(holdings, prices)
  return { holdings, errors, applied, valued, summary: paperSummary(ledger, seed, valued, rates, rate), bar: allocation(valued, rate) }
}
function identities({ valued, summary, bar }, rate = 1400) {
  const sum = krwPositions(valued, rate).reduce((total, row) => total + row.value, 0)
  assert.equal(summary.holdingsValue, sum)
  assert.equal(summary.total, summary.cash + summary.holdingsValue)
  assert.equal(bar.total, sum)
}

test('single buy, split buys, partial sell and full sell keep quantity, cash and value in step', () => {
  const price = { 'KR:XKRX:263860': 68_100 }
  const one = account([kr('a', 'buy', 15, 10_000)], price)
  assert.deepEqual([one.holdings[0].quantity, one.summary.cash, one.summary.holdingsValue], [15, 9_850_000, 1_021_500])
  identities(one)
  const split = account([kr('a', 'buy', 15, 10_000), kr('b', 'buy', 30, 1_000)], price)
  assert.deepEqual([split.holdings[0].quantity, split.holdings[0].costBasis, split.summary.cash, split.summary.holdingsValue], [45, 180_000, 9_820_000, 3_064_500])
  identities(split)
  const partial = account([kr('a', 'buy', 60, 4_000), kr('b', 'sell', 15, 6_000)], price)
  assert.deepEqual([partial.holdings[0].quantity, partial.holdings[0].realizedPnl, partial.summary.cash], [45, 30_000, 9_850_000])
  identities(partial)
  const closed = account([kr('a', 'buy', 15, 10_000), kr('b', 'sell', 15, 12_000)], {})
  assert.deepEqual([closed.summary.holdingsValue, closed.summary.total, closed.bar.total], [0, 10_030_000, 0])
})

test('editing and deleting trades recalculates from the ledger alone', () => {
  const ledger = [kr('a', 'buy', 15, 10_000), kr('b', 'buy', 30, 10_000)]
  const price = { 'KR:XKRX:263860': 10_000 }
  assert.equal(account(ledger, price).holdings[0].quantity, 45)
  assert.equal(account(ledger.filter(item => item.id !== 'b'), price).summary.cash, 9_850_000)
  const edited = account([ledger[0], { ...ledger[1], quantity: 5 }], price)
  assert.deepEqual([edited.holdings[0].quantity, edited.summary.cash, edited.summary.total], [20, 9_800_000, 10_000_000])
})

test('the same stored record twice counts once, two look-alike trades count twice', () => {
  const price = { 'KR:XKRX:263860': 68_100 }
  const twice = account([kr('a', 'buy', 15, 10_000), kr('a', 'buy', 15, 10_000)], price)
  assert.deepEqual(twice.errors, [{ id: 'a', reason: 'duplicate' }])
  assert.deepEqual([twice.holdings[0].quantity, twice.summary.cash, twice.summary.holdingsValue], [15, 9_850_000, 1_021_500])
  assert.equal(account([kr('a', 'buy', 15, 10_000), kr('b', 'buy', 15, 10_000)], price).holdings[0].quantity, 30)
})

test('domestic and foreign positions share one rate, and a changed rate moves value and total together', () => {
  const ledger = [kr('a', 'buy', 10, 10_000), us('u', 2, 100)]
  const price = { 'KR:XKRX:263860': 10_000, 'US:XNAS:AAPL': 100 }
  for (const rate of [1400, 1500]) {
    const result = account(ledger, price, rate)
    assert.equal(result.summary.holdingsValue, 100_000 + 200 * rate)
    assert.equal(result.summary.cash, 10_000_000 - 100_000 - 280_000)
    identities(result, rate)
  }
})

test('a missing price is not zero: the total is withheld and the position is counted as unpriced', () => {
  const { summary } = account([kr('a', 'buy', 10, 10_000), us('u', 2, 100)], { 'KR:XKRX:263860': 10_000 })
  assert.deepEqual([summary.total, summary.holdingsValue, summary.unpriced], [null, null, 1])
})

test('tax counts like a fee, and a recorded rate wins over the reference history', () => {
  const trades = [tx('1', 'buy', '2026-01-02', 10, 100, 10), { ...tx('2', 'sell', '2026-01-03', 10, 100, 5), tax: 3 }]
  assert.equal(buildHoldings(trades).holdings[0].realizedPnl, -18)
  const bought = { id: 'u', market: 'US', exchange: 'XNAS', symbol: 'AAPL', side: 'buy', date: '2026-03-02', quantity: 1, price: 100, fee: 1, tax: 1, currency: 'USD', fxRate: 1300 }
  const { holdings } = buildHoldings([bought])
  const result = paperSummary([bought], 1_000_000, valueHoldings(holdings, { [holdings[0].key]: 100 }), [{ observationDate: '2026-03-02', rate: 9999 }], 1400)
  assert.deepEqual([result.cash, result.total, result.pnl], [1_000_000 - 102 * 1300, 1_000_000 - 102 * 1300 + 140_000, 140_000 - 132_600])
})

test('a top-up is principal, not profit, and no principal means no return rate', () => {
  const price = { 'KR:XKRX:005930': 100 }
  const ledger = [tx('1', 'buy', '2026-01-02', 10, 100)]
  const valued = valueHoldings(buildHoldings(ledger).holdings, price)
  assert.equal(paperSummary(ledger, 100_000, valued, [], null).pnl, 0)
  assert.equal(paperSummary(ledger, 600_000, valued, [], null).pnl, 0)
  assert.equal(paperSummary([], 0, [], [], null).returnPercent, null)
})

test('asset display: stock and cash add up to the total, and booked profit stays out of the unrealized figure', () => {
  const ledger = [tx('1', 'buy', '2026-01-02', 10, 100), tx('2', 'sell', '2026-02-02', 4, 150)]
  const { holdings } = buildHoldings(ledger)
  const valued = valueHoldings(holdings, { [holdings[0].key]: 130 })
  const summary = paperSummary(ledger, 10_000, valued, [], null)
  assert.equal(summary.holdingsValue + summary.cash, summary.total)
  const shares = assetShares(summary.holdingsValue, summary.cash)
  assert.equal(shares.stock + shares.cash, 100)
  assert.equal(shares.stock, 780 / 10_380 * 100)
  const combined = combinedKrw(totalsByCurrency(valued), null)
  assert.equal(combined.marketValue, summary.holdingsValue)
  assert.equal(combined.costBasis, 600)
  assert.equal(combined.unrealizedPnl, 180)
  assert.equal(totalsByCurrency(valued)[0].realizedPnl, 200)
  assert.equal(summary.pnl, 380)
  assert.equal(assetShares(0, 0), null)
  assert.deepEqual(assetShares(0, 500), { stock: 0, cash: 100 })
})

test('displayed asset shares have two decimals and always add up to exactly 100.00 without touching the real shares', () => {
  for (const [stock, cash] of [[33.333, 66.667], [66.66, 33.34], [0.004, 99.996], [99.996, 0.004], [50.005, 49.995], [12.3456, 87.6544], [100, 0], [0, 100]]) {
    const shown = displayShares({ stock, cash })
    assert.equal(Math.round((shown.stock + shown.cash) * 100), 10_000, JSON.stringify({ stock, cash }))
    assert.ok(Math.abs(shown.stock - stock) <= 0.005 + 1e-9)
  }
  const real = { stock: 780 / 10_380 * 100, cash: 9_600 / 10_380 * 100 }
  const before = JSON.stringify(real)
  displayShares(real)
  assert.equal(JSON.stringify(real), before)
})

test('printed weights of any list add up to exactly 100.00; an empty or unpriced list prints nothing', () => {
  for (const values of [[1, 1, 1], [3, 3, 3, 1], [0.001, 99.999], [5], [1, 2, 3, 4, 5, 6, 7], [10, 0, 10]]) {
    const shown = displayWeights(values)
    assert.equal(Math.round(shown.reduce((sum, value) => sum + value, 0) * 100), 10_000, JSON.stringify(values))
    shown.forEach((value, index) => { assert.ok(values[index] > 0 || value === 0); assert.ok(Math.abs(value - values[index] / values.reduce((a, b) => a + b) * 100) < 0.01 + 1e-9) })
  }
  assert.deepEqual(displayWeights([1, 1, 1]), [33.34, 33.33, 33.33])
  assert.equal(displayWeights([]), null)
  assert.equal(displayWeights([0, 0]), null)
  assert.equal(displayWeights([NaN]), null)
})

test('the summary and the rows of one valuation always agree: totals are the sum of the priced rows', () => {
  const { holdings } = buildHoldings([tx('1', 'buy', '2026-12-15', 6, 71_700), tx('2', 'buy', '2026-12-15', 4, 10_000, 0, '000660')])
  for (const prices of [{ 'KR:XKRX:005930': 72_800 }, { 'KR:XKRX:005930': 72_700 }, { 'KR:XKRX:005930': 73_000, 'KR:XKRX:000660': 9_000 }]) {
    const valued = valueHoldings(holdings, Object.fromEntries(Object.entries(prices).map(([key, price]) => [key, price])))
    const [total] = totalsByCurrency(valued)
    const priced = valued.filter(row => row.marketValue !== null)
    assert.equal(total.marketValue, priced.reduce((sum, row) => sum + row.marketValue, 0))
    assert.equal(total.unrealizedPnl, priced.reduce((sum, row) => sum + row.unrealizedPnl, 0))
    assert.equal(total.priced, priced.length)
  }
})

test('the buy amount counts every held position, priced or not; profit stays on the priced ones', () => {
  const holding = (key, currency, costBasis) => ({ key, symbol: key, currency, quantity: 10, costBasis, realizedPnl: 0 })
  const totals = totalsByCurrency(valueHoldings([holding('A', 'KRW', 1000), holding('B', 'KRW', 500), holding('C', 'USD', 20)], { A: 110 }))
  assert.deepEqual(totals.map(total => [total.currency, total.openCost, total.costBasis, total.marketValue, total.unrealizedPnl]),
    [['KRW', 1500, 1000, 1100, 100], ['USD', 20, 0, 0, 0]])
  assert.equal(combinedKrw(totals, 1400).openCost, 29_500)
  // Without a rate the dollar cost cannot be said in won: unknown, never silently left out.
  assert.equal(combinedKrw(totals, null).openCost, null)
})

test('a valuation that covers only some holdings says so, and one that covers none is not zero', () => {
  assert.deepEqual([[0, 0], [3, 0], [3, 1], [3, 3]].map(([open, unpriced]) => valuationCoverage(open, unpriced)), ['full', 'full', 'partial', 'none'])
})
