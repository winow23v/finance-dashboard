import test from 'node:test'
import assert from 'node:assert/strict'
import { autoPrice, availableCash, maxBuyQuantity, newLedgerErrors, quickQuantity, sellableQuantity, practiceBuyRefusal } from './tradeEntry.ts'

const closes = [{ date: '2026-12-10', close: 100 }, { date: '2026-12-11', close: 110 }, { date: '2026-12-14', close: 120 }]
const today = '2026-12-15'
const tx = (id, side, date, quantity, price, extra = {}) =>
  ({ id, market: 'KR', exchange: 'XKRX', symbol: '005930', side, date, quantity, price, fee: 0, currency: 'KRW', ...extra })

test('today prefers the received price, then the last confirmed close', () => {
  assert.equal(autoPrice({ date: today, today, closes, current: { price: 130, label: '현재가' } }).price, 130)
  assert.deepEqual(autoPrice({ date: today, today, closes }), { price: 120, date: '2026-12-14', basis: '최근 확정 종가' })
})

test('a past date never gets a later price', () => {
  assert.equal(autoPrice({ date: '2026-12-11', today, closes }).basis, '해당일 확정 종가')
  assert.deepEqual(autoPrice({ date: '2026-12-13', today, closes }), { price: 110, date: '2026-12-11', basis: '이전 거래일 확정 종가' })
  assert.equal(autoPrice({ date: '2026-12-09', today, closes, latest: closes[2], current: { price: 130, label: '현재가' } }), null)
  assert.equal(autoPrice({ date: '2026-12-10', today, closes: [], latest: closes[2] }), null)
  assert.equal(autoPrice({ date: '2026-12-16', today, closes }), null)
  // A hole of more than ten days is left to the reader.
  assert.equal(autoPrice({ date: '2026-12-09', today, closes: [{ date: '2026-11-20', close: 90 }] }), null)
})

const funded = [{ date: '2026-01-02', amount: 2000 }]

test('money can be spent from the day it was topped up, never before', () => {
  const later = [{ date: '2026-12-01', amount: 1000 }, { date: '2026-12-10', amount: 500 }]
  assert.equal(availableCash([], later, [], '2026-11-30'), 0)
  assert.equal(availableCash([], later, [], '2026-12-01'), 1000)
  assert.equal(availableCash([], later, [], today), 1500)
  assert.equal(availableCash([tx('a', 'buy', '2026-12-05', 8, 100)], later, [], today), 700)
  assert.equal(availableCash([tx('u', 'buy', '2026-12-02', 1, 0.5, { currency: 'USD', market: 'US', fxRate: 1000 })], later, [], '2026-12-02'), 500)
})

test('cash and quantity limits respect trades recorded after the chosen date', () => {
  const ledger = [tx('a', 'buy', '2026-12-01', 10, 100), tx('b', 'sell', '2026-12-10', 8, 100)]
  assert.equal(sellableQuantity(ledger, ledger[0], '2026-12-05'), 2)
  assert.equal(sellableQuantity(ledger, ledger[0], '2026-11-30'), 0)
  assert.equal(sellableQuantity(ledger, ledger[0], '2026-12-12'), 2)
  assert.equal(availableCash(ledger, funded, [], '2026-11-30'), 1000)
  assert.equal(availableCash(ledger, funded, [], '2026-12-05'), 1000)
  assert.equal(availableCash(ledger, funded, [], '2026-12-12'), 1800)
  assert.equal(availableCash([tx('u', 'buy', '2026-12-01', 1, 10, { currency: 'USD', market: 'US' })], funded, [], today), null)
  assert.equal(newLedgerErrors(ledger, tx('c', 'sell', '2026-12-05', 5, 100)).length, 1)
  assert.equal(newLedgerErrors(ledger, tx('d', 'sell', '2026-12-05', 2, 100)).length, 0)
})

test('quick quantities', () => {
  assert.equal(quickQuantity(9, 0.25), 2)
  assert.equal(quickQuantity(2.5, 1), 2.5)
  assert.equal(maxBuyQuantity(1000, 300, 10), 3)
  assert.equal(maxBuyQuantity(10, 0), 0)
})

test('a practice buy is refused when the balance is unknown or too small', () => {
  assert.match(practiceBuyRefusal(100000, null, 10_000_000), /환율/)
  assert.match(practiceBuyRefusal(100, 1400, null), /환율/)
  assert.match(practiceBuyRefusal(100000, 1400, 10_000_000), /초과/)
  assert.equal(practiceBuyRefusal(100, 1400, 10_000_000), null)
  assert.equal(practiceBuyRefusal(10_000_000, 1, 10_000_000), null)
})
