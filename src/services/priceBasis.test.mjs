import assert from 'node:assert/strict'
import { selectQuote } from './priceBasis.ts'
import { test } from 'node:test'
import { confirmedTossHistory, newerTrade, selectDailyProvider } from './priceBasis.ts'

const bar = tradingDate => ({ tradingDate, open: 1, high: 2, low: 1, close: 1, volume: 1 })
const history = dates => ({ currency: 'KRW', timeZone: 'Asia/Seoul', adjustment: 'split-adjusted', completeness: 'complete', bars: dates.map(bar) })
const kst = (iso) => Date.parse(iso + '+09:00')

test('today\'s Toss bar is unconfirmed before 20:05 KST and confirmed after', () => {
  const h = history(['2026-12-04', '2026-12-07'])
  assert.equal(confirmedTossHistory(h, kst('2026-12-07T16:46:00')).excludedUnconfirmed, '2026-12-07')
  assert.equal(confirmedTossHistory(h, kst('2026-12-07T16:46:00')).history.bars.length, 1)
  assert.equal(confirmedTossHistory(h, kst('2026-12-07T20:06:00')).excludedUnconfirmed, null)
  assert.equal(confirmedTossHistory(h, kst('2026-12-08T09:00:00')).history.bars.length, 2)
})

test('provider selection uses exactly one series and prefers longer, current Toss', () => {
  const toss = history(['2026-12-03', '2026-12-04', '2026-12-07']), krx = history(['2026-12-03', '2026-12-04'])
  const during = selectDailyProvider({ krx, toss, now: kst('2026-12-07T10:00:00') })
  assert.equal(during.provider, 'toss'); assert.equal(during.history.bars.length, 2); assert.equal(during.excludedUnconfirmed, '2026-12-07')
  const shorter = selectDailyProvider({ krx: history(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']), toss, now: kst('2026-12-07T21:00:00') })
  assert.equal(shorter.provider, 'krx'); assert.equal(shorter.reason, 'toss-shorter-than-krx')
  const older = selectDailyProvider({ krx: history(['2026-12-04', '2026-12-07']), toss: history(['2026-12-02', '2026-12-03']), now: kst('2026-12-08T09:00:00') })
  assert.equal(older.provider, 'krx'); assert.equal(older.reason, 'toss-older-than-krx')
  assert.equal(selectDailyProvider({ krx, toss: null }).provider, 'krx')
  assert.equal(selectDailyProvider({ krx: null, toss: null }).history, null)
})

test('the newer trade time wins between stream and REST, and an untimed value never replaces a timed one', () => {
  const stream = { price: 1, observedAt: '2026-12-07T09:00:00Z' }, rest = { price: 2, observedAt: '2026-12-07T10:59:00Z' }
  assert.equal(newerTrade(stream, rest).via, 'rest')
  assert.equal(newerTrade(rest, stream).via, 'stream')
  assert.equal(newerTrade(null, rest).via, 'rest')
  assert.equal(newerTrade(stream, { price: 3, observedAt: null }).via, 'stream')
  assert.equal(newerTrade(null, null), null)
})

test('one price per symbol: later day wins, same day keeps the close, unverified reference gives no rate', () => {
  const close = { price: 100, change: 2, changePercent: 2.04, tradingDate: '2026-12-11', volume: 5, turnover: 500 }
  const trade = (observedAt, price = 110) => ({ price, observedAt })
  // Monday trade against Friday's close.
  const live = selectQuote('KR', close, trade('2026-12-14T10:00:00+09:00'))
  assert.deepEqual([live.price, live.change, Math.round(live.changePercent), live.tradingDate, live.turnover], [110, 10, 10, '2026-12-14', null])
  // A trade on the close's own day, or older, never replaces it or moves its denominator.
  assert.equal(selectQuote('KR', close, trade('2026-12-11T19:59:00+09:00')), close)
  assert.equal(selectQuote('KR', close, trade('2026-12-10T10:00:00+09:00')), close)
  assert.equal(selectQuote('KR', close, trade('2026-12-13T10:00:00+09:00')), close)
  assert.equal(selectQuote('KR', close, null), close)
  // Collection two days behind: the price moves, the rate is unknown, not 0.
  const behind = selectQuote('KR', close, trade('2026-12-15T10:00:00+09:00'))
  assert.deepEqual([behind.price, behind.change, behind.changePercent], [110, null, null])
  // The exchange calendar can verify a reference across a holiday.
  assert.equal(selectQuote('KR', close, trade('2026-12-15T10:00:00+09:00'), { date: '2026-12-15', previous: '2026-12-11' }).change, 10)
  assert.equal(selectQuote('KR', close, trade('2026-12-14T10:00:00+09:00', 200)).changePercent, null)
  // US trades are dated in New York: 06:00 KST on the 15th is still the 14th there.
  assert.equal(selectQuote('US', close, trade('2026-12-15T06:00:00+09:00')).tradingDate, '2026-12-14')
  const unconfirmed = selectQuote('US', undefined, trade('2026-12-14T23:00:00Z'))
  assert.deepEqual([unconfirmed.price, unconfirmed.changePercent], [110, null])
})

test('a holding is priced by a live trade before its close arrives, and stops waiting on its own', async () => {
  const { holdingQuote } = await import('./priceBasis.ts')
  const trade = { price: 110, observedAt: '2026-12-16T02:17:20Z' }
  const close = { price: 100, change: 1, date: '2026-12-15' }
  const first = holdingQuote('KR', { confirmed: undefined, cached: undefined, trade, waited: false })
  assert.deepEqual([first.status, first.quote.price, first.quote.change], ['ok', 110, null])
  assert.equal(holdingQuote('KR', { confirmed: close, cached: undefined, trade, waited: false }).quote.change, 10)
  assert.equal(holdingQuote('KR', { confirmed: undefined, cached: undefined, trade: null, waited: false }).status, 'loading')
  assert.deepEqual(holdingQuote('KR', { confirmed: undefined, cached: close, trade: null, waited: true }), { quote: { ...close, delayed: true }, status: 'stale' })
  assert.deepEqual(holdingQuote('KR', { confirmed: undefined, cached: undefined, trade: null, waited: true }), { quote: { price: null, change: null, date: null }, status: 'failed' })
  assert.equal(holdingQuote('KR', { confirmed: { price: null, change: null, date: null }, cached: undefined, trade: null, waited: false }).status, 'failed')
})
