import test from 'node:test'
import assert from 'node:assert/strict'
import { autoPrice, availableCash, maxBuyQuantity, newLedgerErrors, quickQuantity, sellableQuantity, practiceBuyRefusal, editRefusal } from './tradeEntry.ts'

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

// Editing is judged on the ledger as it would be saved, not on one with the old record taken out.
test('a buy whose sale paid for later trades can still be edited', () => {
  const deposits = [{ date: '2026-12-01', amount: 100_000 }]
  const ledger = [tx('a', 'buy', '2026-12-01', 1, 100_000), tx('s', 'sell', '2026-12-02', 1, 100_000),
    tx('b', 'buy', '2026-12-03', 1, 100_000, { symbol: '000660' })]
  const edit = patch => editRefusal(ledger, { ...ledger[0], ...patch }, deposits, [])
  assert.equal(edit({ memo: '복기' }), null)
  assert.equal(edit({ price: 90_000 }), null)
  assert.equal(edit({ price: 100_001 }), 'cash')
  assert.equal(edit({ date: '2026-12-02' }), null, 'same day: the sale covers it')
  assert.equal(edit({ date: '2026-12-03' }), 'oversell', 'the sale would come before the purchase')
  assert.equal(edit({ quantity: 0.5, price: 100_000 }), 'oversell')
  assert.equal(availableCash(ledger, deposits, [], '2026-12-01', 'a'), 100_000)
})

test('a sale that pays for a later buy cannot be shrunk, and an old shortfall does not block a memo', () => {
  const deposits = [{ date: '2026-12-01', amount: 100_000 }]
  const ledger = [tx('a', 'buy', '2026-12-01', 1, 100_000), tx('s', 'sell', '2026-12-02', 1, 100_000),
    tx('b', 'buy', '2026-12-03', 1, 100_000, { symbol: '000660' })]
  assert.equal(editRefusal(ledger, { ...ledger[1], price: 99_000 }, deposits, []), 'cash')
  assert.equal(editRefusal(ledger, { ...ledger[1], price: 110_000 }, deposits, []), null)
  // A real ledger may hold a sale left short by a removed record.
  const short = [tx('s', 'sell', '2026-12-02', 1, 100)]
  assert.equal(editRefusal(short, { ...short[0], memo: '메모', tags: ['기록'] }), null)
  assert.equal(editRefusal(short, { ...short[0], quantity: 2 }), 'oversell')
})

{
  const { orderSellCandidates, recordSellCandidates, sameListing } = await import('./tradeEntry.ts')
  const trade = (id, symbol, side, date, quantity) => ({ id, market: 'KR', exchange: 'XKRX', symbol, name: symbol, side, date, quantity, price: 100, fee: 0, currency: 'KRW' })
  const none = () => 0

  test('orders may sell only open positions, less what open sell orders hold', () => {
    const holdings = [{ market: 'KR', exchange: 'XKRX', symbol: 'A', currency: 'KRW', quantity: 10 },
      { market: 'KR', exchange: 'XKRX', symbol: 'B', currency: 'KRW', quantity: 5 },
      { market: 'KR', exchange: 'XKRX', symbol: 'C', currency: 'KRW', quantity: 0 }]
    const list = orderSellCandidates(holdings, stock => stock.symbol === 'A' ? 4 : 5)
    assert.deepEqual(list.map(item => [item.stock.symbol, item.held, item.reserved, item.sellable]), [['A', 10, 4, 6], ['B', 5, 5, 0]])
    assert.equal(list[0].reason, null)
    assert.match(list[1].reason, /예약/)
    assert.deepEqual(orderSellCandidates([], none), [])
  })

  test('a recorded sell lists what was held on its date', () => {
    const ledger = [trade('1', 'A', 'buy', '2026-03-02', 10), trade('2', 'A', 'sell', '2026-06-01', 10), trade('3', 'B', 'buy', '2026-09-01', 3)]
    const march = recordSellCandidates(ledger, '2026-03-10', none)
    assert.deepEqual(march.map(item => [item.stock.symbol, item.held, item.sellable]), [['A', 10, 0]])
    assert.match(march[0].reason, /이후 날짜/)
    assert.deepEqual(recordSellCandidates(ledger, '2026-10-01', none).map(item => [item.stock.symbol, item.sellable]), [['B', 3]])
    assert.deepEqual(recordSellCandidates(ledger, '2026-02-01', none), [])
    assert.equal(recordSellCandidates(ledger, '2026-10-01', () => 2)[0].sellable, 1)
  })

  test('a sell being changed keeps its stock and does not count against itself', () => {
    const ledger = [trade('1', 'A', 'buy', '2026-03-02', 10), trade('2', 'A', 'sell', '2026-06-01', 10)]
    assert.deepEqual(recordSellCandidates(ledger, '2026-06-01', () => 99, ledger[1]).map(item => [item.stock.symbol, item.sellable]), [['A', 10]])
    assert.deepEqual(recordSellCandidates(ledger, '2026-02-01', none, ledger[1]).map(item => [item.stock.symbol, item.held, item.sellable]), [['A', 0, 0]])
  })

  test('a US ticker matches the held position whichever exchange code names it; a KR code does not', () => {
    const held = [{ market: 'US', exchange: 'XNAS', symbol: 'AAPL' }, { market: 'KR', exchange: 'XKRX', symbol: '005930' }]
    assert.equal(sameListing(held, { market: 'US', exchange: 'US', symbol: 'AAPL' }).exchange, 'XNAS')
    assert.equal(sameListing(held, { market: 'KR', exchange: 'OTHER', symbol: '005930' }), undefined)
    assert.equal(sameListing(held, { market: 'US', exchange: 'US', symbol: 'MSFT' }), undefined)
  })
}

test('a sell selection whose position ran out, or that could mean two positions, resolves to nothing', async () => {
  const { sameListing } = await import('./tradeEntry.ts')
  const nasdaq = { market: 'US', exchange: 'XNAS', symbol: 'AAPL' }, other = { market: 'US', exchange: 'US', symbol: 'AAPL' }
  assert.equal(sameListing([other], nasdaq, [nasdaq, other]), undefined)
  assert.equal(sameListing([nasdaq, other], { ...nasdaq, exchange: 'XNYS' }), undefined)
  assert.equal(sameListing([nasdaq], other, [nasdaq]).exchange, 'XNAS')
})

test('a recorded buy whose position is closed keeps its own exchange code', async () => {
  const { sameListing } = await import('./tradeEntry.ts')
  const closed = { market: 'US', exchange: 'XNAS', symbol: 'AAPL' }, open = { market: 'US', exchange: 'US', symbol: 'AAPL' }
  assert.equal(sameListing([open], closed, [closed, open]), undefined)
})
