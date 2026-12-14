import assert from 'node:assert/strict'
import { selectQuote } from './priceBasis.ts'
import { test } from 'node:test'
import { confirmedTossHistory, integratedChange, newerTrade, selectDailyProvider } from './priceBasis.ts'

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

test('integrated change is computed only against a reference close of a known date', () => {
  const krx = { price: 70000, change: 1000, tradingDate: '2026-12-04' }
  const next = integratedChange(71400, '2026-12-07T01:30:00Z', krx) // 10:30 KST on the next trading day
  assert.equal(next.referenceKind, 'latest-close'); assert.equal(next.referenceDate, '2026-12-04')
  assert.ok(Math.abs(next.percent - 2) < 1e-9)
  const same = integratedChange(70500, '2026-12-04T10:00:00Z', krx) // 19:00 KST on the close date (after-hours)
  assert.equal(same.referenceKind, 'previous-close'); assert.equal(same.referencePrice, 69000)
  assert.equal(integratedChange(70500, '2026-12-03T01:00:00Z', krx).percent, null) // older than the close: no reference
  assert.equal(integratedChange(70500, '2026-12-07T01:00:00Z', null).percent, null)
  assert.equal(integratedChange(70500, '2026-12-04T01:00:00Z', { ...krx, change: null }).percent, null)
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
