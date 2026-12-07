import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildTossHistory, confirmedDailyBars, intradayIndicators } from './tossHistory.ts'
import { calculateTechnicalIndicators, ohlcvQuality } from './technicalIndicators.ts'

const days = n => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2024, 0, 1) + i * 86_400_000).toISOString().slice(0, 10))
const series = (n, price = i => 100 + i, factor = () => 1, volume = () => 1000) => days(n).map((tradingDate, i) => {
  const p = Math.round(price(i) * factor(i) * 100) / 100
  return { time: tradingDate + 'T00:00:00+09:00', tradingDate, open: p, high: p + 1, low: p - 1, close: p, volume: Math.round(volume(i) / factor(i)) }
})

test('adjusted bars feed the engine and keep a provider-declared basis', () => {
  const result = buildTossHistory({ adjusted: true, bars: series(400) }, { adjusted: false, bars: series(400) }, { requested: 800 })
  assert.equal(result.history.adjustment, 'split-adjusted')
  assert.equal(result.history.adjustmentVerification, 'provider-declared')
  assert.equal(result.history.completeness, 'complete')
  assert.equal(result.shortfall, true)
  assert.equal(result.received, 400)
  const indicators = calculateTechnicalIndicators(result.history)
  assert.ok(indicators.sma[365] > 0 && indicators.ema[200] > 0 && indicators.rsi14 !== null && indicators.macd.signal !== null && indicators.obv)
})

test('a split is detected from the adjusted/unadjusted ratio and volume adjustment is checked, not assumed', () => {
  const rawSeries = series(60, i => i < 30 ? 500 + i : 100 + i)
  const adjusted = series(60, i => i < 30 ? (500 + i) / 5 : 100 + i, () => 1, () => 1000).map((bar, i) => ({ ...bar, volume: i < 30 ? 5000 : 1000 }))
  const result = buildTossHistory({ adjusted: true, bars: adjusted }, { adjusted: false, bars: rawSeries.map(bar => ({ ...bar, volume: 1000 })) })
  assert.equal(result.basisChanges.length, 1)
  assert.equal(result.basisChanges[0].tradingDate, days(60)[30])
  assert.equal(result.basisChanges[0].kind, 'split')
  assert.equal(result.volumeAdjustment, 'verified-split-adjusted')
  const wrongVolume = buildTossHistory({ adjusted: true, bars: adjusted.map(bar => ({ ...bar, volume: 1000 })) }, { adjusted: false, bars: rawSeries.map(bar => ({ ...bar, volume: 1000 })) })
  assert.equal(wrongVolume.volumeAdjustment, 'unknown')
  assert.equal(wrongVolume.history.volumeAdjustmentVerification, 'unknown')
})

test('quality gates stay in force: unresolved large gaps restart the analysis window and are never hidden', () => {
  const jumped = series(80, i => i < 40 ? 100 : 40)
  const result = buildTossHistory({ adjusted: true, bars: jumped }, null)
  const quality = ohlcvQuality(result.history)
  assert.equal(quality.signalsAllowed, false)
  assert.deepEqual(quality.unresolved, [days(80)[40]])
  assert.ok(result.notes.includes('unadjusted-series-not-supplied'))
})

test('missing sessions and bad bars are reported', () => {
  const bars = series(30); bars.splice(10, 15)
  const gap = buildTossHistory({ adjusted: true, bars }, null)
  assert.equal(gap.history.completeness, 'missing-observations')
  assert.equal(gap.gaps.length, 1)
  const bad = buildTossHistory({ adjusted: true, bars: [...series(5), { time: 'x', tradingDate: 'nope', open: 1, high: 1, low: 1, close: 1, volume: 1 }] }, null)
  assert.ok(bad.notes.some(note => note.startsWith('rejected-bars')))
  assert.equal(buildTossHistory({ adjusted: true, bars: series(1) }, null).history, null)
  assert.equal(buildTossHistory({ adjusted: false, bars: series(30) }, null).history, null)
})

test('intraday indicators exclude the unconfirmed last bar', () => {
  const start = Date.parse('2026-12-07T00:00:00Z')
  const bars = Array.from({ length: 60 }, (_, i) => ({ time: new Date(start + i * 900_000).toISOString(), open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 10 }))
  const now = Date.parse(bars[59].time) + 5 * 60_000
  const result = intradayIndicators(bars, 15, now)
  assert.equal(result.unconfirmedAt, bars[59].time)
  assert.equal(result.confirmedObservations, 59)
  assert.equal(result.sma[20], 148.5)
  assert.equal(result.rsi14, 100)
  assert.equal(result.ema[100], null)
  assert.equal(result.obv, 580)
  assert.equal(intradayIndicators(bars, 15, now + 20 * 60_000).unconfirmedAt, null)
})

test('daily bars use the exchange trading date and drop the unsettled day', () => {
  // KST midnight Monday is Sunday in UTC; the label must stay Monday.
  const bar = tradingDate => ({ tradingDate, time: new Date(tradingDate + 'T00:00:00+09:00').toISOString() })
  const bars = ['2026-12-04', '2026-12-07'].map(bar)
  assert.equal(bars[1].time.slice(0, 10), '2026-12-06')
  const dates = now => confirmedDailyBars(bars, Date.parse(now)).map(item => item.tradingDate)
  assert.deepEqual(dates('2026-12-07T14:00:00+09:00'), ['2026-12-04'])
  assert.deepEqual(dates('2026-12-07T20:05:00+09:00'), ['2026-12-04', '2026-12-07'])
  assert.deepEqual(dates('2026-12-08T08:00:00+09:00'), ['2026-12-04', '2026-12-07'])
})
