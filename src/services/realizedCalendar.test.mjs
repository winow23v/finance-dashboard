import assert from 'node:assert/strict'
import { test } from 'node:test'
import { replayLedger } from './performance.ts'
import { cumulativeRealized, dayTone, monthCells, shiftMonth, tradingDays } from './realizedCalendar.ts'

const tx = (id, side, date, quantity, price, over = {}) => ({ id, market: 'KR', exchange: 'XKRX', symbol: '005930', side, date, quantity, price, fee: 0, currency: 'KRW', ...over })
const days = list => { const ledger = replayLedger(list); return tradingDays(list, ledger.closed, ledger.refused) }

test('realized results land on the day of the sale; a buy-only day is not a loss', () => {
  const map = days([tx('a', 'buy', '2026-12-01', 10, 100), tx('b', 'sell', '2026-12-03', 4, 150), tx('c', 'sell', '2026-12-07', 6, 80)])
  assert.equal(dayTone(map.get('2026-12-01')), 'trade')
  assert.equal(dayTone(map.get('2026-12-02')), 'none')
  assert.equal(map.get('2026-12-03').pnlKrw, 200)
  assert.equal(dayTone(map.get('2026-12-07')), 'down')
  assert.deepEqual(cumulativeRealized(map, null), [{ time: '2026-12-03', close: 200 }, { time: '2026-12-07', close: 80 }])
  assert.deepEqual(cumulativeRealized(map, '2026-12-04'), [{ time: '2026-12-07', close: -120 }])
})
test('a USD sale without its recorded rate is unknown, not converted', () => {
  const us = { market: 'US', exchange: 'US', symbol: 'AAPL', currency: 'USD' }
  const map = days([tx('a', 'buy', '2026-12-01', 1, 100, us), tx('b', 'sell', '2026-12-02', 1, 120, us)])
  assert.equal(dayTone(map.get('2026-12-02')), 'unknown')
  assert.deepEqual(cumulativeRealized(map, null), [])
})
test('USD results use the rates recorded on the trades', () => {
  const us = rate => ({ market: 'US', exchange: 'US', symbol: 'AAPL', currency: 'USD', fxRate: rate })
  const map = days([tx('a', 'buy', '2026-12-01', 1, 100, us(1000)), tx('b', 'sell', '2026-12-02', 1, 120, us(1100))])
  assert.equal(map.get('2026-12-02').pnlKrw, 32_000)
})
test('refused records are not trading activity', () => {
  const map = days([tx('a', 'sell', '2026-12-01', 1, 100)])
  assert.equal(map.size, 0)
})
test('month grid', () => {
  assert.equal(monthCells('2026-12').length, 2 + 31)
  assert.equal(monthCells('2026-12')[2], '2026-12-01')
  assert.equal(shiftMonth('2026-01', -1), '2025-12')
})
