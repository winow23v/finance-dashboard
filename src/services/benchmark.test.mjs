import assert from 'node:assert/strict'
import test from 'node:test'
import { addSnapshot, cumulativeReturns, dailySnapshot, fixTradeRates, holdReasons, netInvested, parseSnapshots, priceBehind, usdAtTradeRates } from './benchmark.ts'

const snap = (date, value, KRW, kospi = 100) => ({ date, value, invested: { KRW, USD: 0 }, kospi })

test('money added between saved days is not counted as a return', () => {
  const rows = [snap('2026-12-01', 1000, 1000), snap('2026-12-02', 2100, 2000, 110)]
  const [first, second] = cumulativeReturns(rows).points
  assert.deepEqual([first.account, first.kospi], [0, 0])
  assert.ok(Math.abs(second.account - 10) < 1e-9 && Math.abs(second.kospi - 10) < 1e-9)
})

test('one row per trading day, and an older day never rewrites history', () => {
  // Same ledger: the first observation stays, so a later exchange rate cannot move it. A changed ledger replaces it.
  assert.deepEqual(addSnapshot([snap('2026-12-02', 1, 1)], snap('2026-12-02', 2, 1)).map(row => row.value), [1])
  const rows = addSnapshot([snap('2026-12-02', 1, 1)], snap('2026-12-02', 2, 2))
  assert.deepEqual(rows.map(row => row.value), [2])
  assert.deepEqual(addSnapshot(rows, snap('2026-12-01', 3, 1)).map(row => row.date), ['2026-12-02'])
  assert.deepEqual(netInvested([{ id: 'a', side: 'buy', quantity: 2, price: 10, fee: 1, currency: 'KRW' },
    { id: 'b', side: 'sell', quantity: 1, price: 12, fee: 1, currency: 'KRW' }]), { KRW: 10, USD: 0 })
})

const usd = (date, value, USD, usdKrw) => ({ date, value, invested: { KRW: 0, USD }, kospi: 100, ...(usdKrw ? { usdKrw } : {}) })

test('USD money keeps the rate saved on its day, whatever the rate is now', () => {
  const { points, gap } = cumulativeReturns([usd('2026-12-01', 100_000, 100, 1000), usd('2026-12-02', 200_000, 200, 1000)])
  assert.equal(gap, null)
  assert.ok(Math.abs(points[1].account) < 1e-9)
})

test('a step with USD money and no saved rate is reported and both lines restart after it', () => {
  const rows = parseSnapshots([usd('2026-12-01', 100_000, 100), usd('2026-12-02', 200_000, 200),
    { ...usd('2026-12-03', 220_000, 200, 1100), kospi: 110 }])
  const { points, gap } = cumulativeReturns(rows)
  assert.deepEqual(gap, { from: '2026-12-01', to: '2026-12-02' })
  assert.deepEqual(points.map(point => point.date), ['2026-12-02', '2026-12-03'])
  assert.ok(Math.abs(points[1].account - 10) < 1e-9 && Math.abs(points[1].kospi - 10) < 1e-9)
  // Older rows without any USD step stay comparable as they are.
  assert.equal(cumulativeReturns([snap('2026-12-01', 1, 1), snap('2026-12-02', 1, 1)]).gap, null)
})

const input = (date, holdings, extra = {}) => ({ kospi: { date, close: 100 }, value: 1000, invested: { KRW: 1000, USD: 0 }, usdKrw: 1400,
  usdLedger: false, holdings: holdings.map(([market, priceDate]) => ({ market, priceDate })), ...extra })

test('a day is recorded only when every price belongs to it', () => {
  assert.equal(dailySnapshot(input('2026-12-11', [['KR', '2026-12-11'], ['US', '2026-12-10']]))?.usdKrw, 1400)
  for (const holdings of [[['KR', '2026-12-10']], [['KR', null]], [['US', '2026-12-09']], [['US', '2026-12-14']],
    [['KR', '2026-12-11'], ['KR', undefined]]]) assert.equal(dailySnapshot(input('2026-12-11', holdings)), null)
  // Thanksgiving and a weekend are not missing US sessions.
  assert.ok(dailySnapshot(input('2026-11-27', [['US', '2026-11-25']])))
  assert.ok(dailySnapshot(input('2026-12-14', [['US', '2026-12-11']])))
  assert.equal(dailySnapshot(input('2026-12-11', [], { value: null })), null)
  assert.equal(dailySnapshot(input('2026-12-11', [], { usdLedger: true, usdKrw: null })), null)
})

test('a price is read again only when the benchmark day has passed it', () => {
  assert.equal(priceBehind('KR', '2026-12-10', '2026-12-11'), true)
  assert.equal(priceBehind('KR', '2026-12-11', '2026-12-11'), false)
  assert.equal(priceBehind('US', '2026-12-10', '2026-12-11'), false)
})

const history = [{ observationDate: '2026-12-04', rate: 1000 }, { observationDate: '2026-12-07', rate: 1200 }]
const trade = (id, date, price) => ({ id, side: 'buy', date, quantity: 1, price, fee: 0, currency: 'USD' })

test('a trade-date rate is the last publication up to 10 days back and is never replaced', () => {
  const book = fixTradeRates({}, [trade('a', '2026-12-06', 100), trade('b', '2025-01-02', 100)], history)
  assert.deepEqual(book, { '2026-12-06': { rate: 1000, observationDate: '2026-12-04' } })
  assert.equal(fixTradeRates(book, [trade('a', '2026-12-06', 100)], [{ observationDate: '2026-12-06', rate: 9999 }]), book)
})

test('flows use the trade-date rate, not the rate of the day they were observed', () => {
  const book = fixTradeRates({}, [trade('a', '2026-12-04', 100), trade('b', '2026-12-07', 100)], history)
  const row = (date, txs, value, usdKrw) => ({ date, value, kospi: 100, usdKrw, invested: netInvested(txs), usdAtTrade: usdAtTradeRates(txs, new Set(), book) })
  const txs = [trade('a', '2026-12-04', 100), trade('b', '2026-12-07', 100)]
  // Day 2 adds USD 100 bought at 1200 and is valued at 1300: 130,000 + 130,000 - 120,000 flow over 100,000 = +40%.
  const { points, approximate } = cumulativeReturns([row('2026-12-04', txs.slice(0, 1), 100_000, 1000), row('2026-12-07', txs, 260_000, 1300)])
  assert.equal(approximate, false)
  assert.ok(Math.abs(points[1].account - 40) < 1e-9)
  // A row without trade-date figures (saved by v3.7) falls back to the saved observation rate and says so.
  const old = cumulativeReturns([usd('2026-12-04', 100_000, 100, 1000), row('2026-12-07', txs, 260_000, 1300)])
  assert.equal(old.approximate, true)
  assert.ok(Math.abs(old.points[1].account - 30) < 1e-9)
})

test('the reason for holding a day is named per holding', () => {
  const reasons = holdReasons(input('2026-12-11', [['KR', '2026-12-10'], ['US', '2026-12-14'], ['KR', null]], { ratesLoading: true }))
  assert.deepEqual(reasons.map(hold => hold.reason), ['behind', 'ahead', 'no-price', 'trade-rate'])
  assert.deepEqual(holdReasons(input('2026-12-11', [['KR', '2026-12-11']])), [])
})

test('a failed trade-rate read is named instead of waiting silently', () => {
  assert.deepEqual(holdReasons(input('2026-12-11', [], { ratesFailed: true })).map(hold => hold.reason), ['trade-rate-failed'])
  assert.equal(dailySnapshot(input('2026-12-11', [], { ratesFailed: true })), null)
})
