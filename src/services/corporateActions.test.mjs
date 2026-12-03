import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeDailyHistory } from './technicalAnalysis.ts'
import { summarizeWatchlistHistory } from './watchlistAnalysis.ts'
import { calculatePriceReturns, calculateTechnicalIndicators, completedWeeklyBars, ohlcvQuality,
  technicalChartSeries, technicalDivergences, technicalQualityMessage, weeklyBars } from './technicalIndicators.ts'
import { technicalRisk } from './technicalRisk.ts'
import { analysisSource, krxResponse, trendHistory, verifiedActions } from './test-fixtures/corporateActions.mjs'

function both(history) {
  const detail = analyzeDailyHistory(history, analysisSource)
  const watchlist = summarizeWatchlistHistory(krxResponse(history))
  assert.deepEqual(watchlist.quality, detail.quality)
  assert.equal(technicalQualityMessage(watchlist.quality), technicalQualityMessage(detail.quality))
  return { detail, watchlist }
}

test('normal rising and falling raw prices retain trend analysis with an honest adjustment warning', () => {
  for (const [direction, trend] of [['up', 'up'], ['down', 'down']]) {
    const history = trendHistory({ direction })
    const { detail, watchlist } = both(history)
    assert.equal(watchlist.trend, trend)
    assert.equal(detail.assessment.trend, trend)
    assert.equal(detail.quality.priceStatus, 'unadjusted')
    assert.equal(detail.quality.signalStatus, 'adjustment-unverified')
    assert.ok(detail.quality.signalsAllowed)
  }
})

for (const [name, factor] of [['2:1 split', 2], ['5:1 split', 5], ['reverse split', .2]]) {
  test(`${name}: reproduces CR-02 and withholds every contaminated signal, retaining raw prices`, () => {
    const history = trendHistory({ factor })
    const unchanged = structuredClone(history)
    const { detail, watchlist } = both(history)
    assert.equal(watchlist.trend, 'unavailable')
    assert.equal(watchlist.rsi, null)
    assert.equal(watchlist.aboveEma20, null)
    assert.equal(detail.quality.signalStatus, 'indicator-unreliable')
    assert.equal(detail.quality.priceStatus, 'suspected-corporate-action')
    assert.deepEqual(detail.quality.events, [], 'price gaps never confirm an action')
    assert.deepEqual(detail.quality.unresolved, [history.bars[300].tradingDate])
    for (const section of ['direction', 'movingAverages', 'momentum', 'strength', 'volatility', 'volume', 'supportResistance', 'divergence', 'scenarios']) {
      assert.equal(detail[section].value, null, section)
    }
    assert.equal(detail.assessment, null)
    assert.equal(detail.plan, null)
    assert.equal(calculateTechnicalIndicators(history), null)
    assert.deepEqual(technicalDivergences(history), [])
    assert.ok(Object.values(calculatePriceReturns(history)).every(value => value === null))
    const points = technicalChartSeries(history)
    assert.equal(points.at(-1).close, history.bars.at(-1).close)
    for (const key of ['ema20', 'ema50', 'ema100', 'ema200', 'sma365', 'volume20', 'volume50', 'rsi', 'macd', 'signal']) {
      assert.ok(points.every(point => point[key] === null), key)
    }
    assert.ok(technicalRisk(detail.assessment, detail.indicators, false).incomplete)
    assert.deepEqual(history, unchanged, 'no local price or volume rebasing')
  })
}

test('confirmed split or reverse split blocks raw data even when a gap is smaller than the heuristic', () => {
  for (const type of ['split', 'reverse-split']) {
    const history = trendHistory({ factor: 1.1 })
    history.corporateActions = verifiedActions(history, type)
    const { detail } = both(history)
    assert.equal(detail.quality.signalStatus, 'corporate-action-confirmed')
    assert.equal(detail.indicators, null)
  }
})

test('cash dividend needs total-return adjustment; split adjustment alone does not cover it', () => {
  for (const adjustment of ['unadjusted', 'split-adjusted', 'total-return-adjusted']) {
    const history = trendHistory()
    history.adjustment = adjustment
    history.adjustmentVerification = 'verified'
    history.corporateActions = verifiedActions(history, 'cash-dividend')
    const { detail } = both(history)
    assert.equal(detail.quality.signalStatus, 'corporate-action-confirmed')
    assert.equal(!!detail.indicators, adjustment === 'total-return-adjusted')
  }
})

test('provider-adjusted prices restore analysis; split volume must have an explicit comparable basis', () => {
  const history = trendHistory()
  history.adjustment = 'split-adjusted'
  history.adjustmentVerification = 'verified'
  history.corporateActions = verifiedActions(history, 'split')
  const noVolume = both(history).detail
  assert.ok(noVolume.indicators)
  assert.equal(noVolume.indicators.volume.ratio, null)
  assert.equal(noVolume.indicators.volumeSma20, null)
  assert.ok(technicalChartSeries(history).every(point => point.volume20 === null))
  history.volumeAdjustment = 'split-adjusted'
  history.volumeAdjustmentVerification = 'verified'
  const { detail, watchlist } = both(history)
  assert.equal(detail.assessment.trend, 'up')
  assert.ok(watchlist.rsi > 90)
  assert.equal(detail.indicators.volume.ratio, 1)
  assert.equal(detail.quality.priceStatus, 'adjusted')
})

test('genuine market crash stays analyzable with verified no-action coverage or adjusted prices', () => {
  const history = trendHistory({ factor: 2 })
  for (const bar of history.bars) bar.listedShares = 1000000
  // A verified empty event list distinguishes an actual move from unknown corporate actions.
  history.corporateActions = verifiedActions(history)
  assert.ok(both(history).detail.indicators)
  assert.equal(both(history).detail.quality.signalStatus, 'adjustment-unverified')
  history.adjustment = 'total-return-adjusted'
  history.adjustmentVerification = 'verified'
  assert.ok(both(history).watchlist.rsi < 20)
  assert.equal(both(history).detail.quality.signalStatus, 'normal')
  delete history.corporateActions
  history.adjustment = 'unadjusted'
  assert.equal(both(history).detail.indicators, null, 'without evidence the cause remains unknown')
})

test('partial event coverage and unavailable price basis cannot certify continuity', () => {
  const history = trendHistory({ factor: 5 })
  history.corporateActions = verifiedActions(history)
  history.corporateActions.from = history.bars[301].tradingDate
  assert.equal(both(history).detail.indicators, null)
  const unknown = { ...trendHistory(), adjustment: 'unknown' }
  assert.equal(both(unknown).detail.quality.priceStatus, 'unknown')
  assert.equal(both(unknown).detail.indicators, null)
  assert.equal(ohlcvQuality({ ...unknown, bars: [] }).signalStatus, 'insufficient-data')
})

test('weekly aggregation rejects a candle spanning an unadjusted action instead of mixing scales', () => {
  const history = trendHistory({ factor: 5, at: 303 })
  history.corporateActions = verifiedActions(history, 'split', 303)
  const weeks = weeklyBars(history)
  const affected = weeks.find(week => week.status === 'corporate-action-unverified')
  assert.ok(affected)
  assert.ok(!completedWeeklyBars(history).some(bar => bar.tradingDate === affected.bar.tradingDate))
  const adjusted = { ...trendHistory(), adjustment: 'total-return-adjusted', adjustmentVerification: 'verified', corporateActions: history.corporateActions }
  assert.ok(weeklyBars(adjusted).every(week => week.status !== 'corporate-action-unverified'))
})

test('future actions do not affect past analysis; metadata corrections invalidate the cache', () => {
  const history = trendHistory()
  history.corporateActions = verifiedActions(history, 'split')
  const original = analyzeDailyHistory(history, analysisSource)
  assert.equal(original.indicators, null)
  history.adjustment = 'total-return-adjusted'
  history.adjustmentVerification = 'verified'
  const corrected = analyzeDailyHistory(history, analysisSource)
  assert.ok(corrected.indicators)
  assert.notEqual(corrected, original)
  const past = { ...history, adjustment: 'unadjusted', bars: history.bars.slice(0, 280) }
  assert.ok(analyzeDailyHistory(past, analysisSource).indicators)
})

test('share-count changes without a matching price rescaling do not block normal price analysis', () => {
  const history = trendHistory()
  for (const bar of history.bars.slice(300)) bar.listedShares += 100
  const { detail, watchlist } = both(history)
  assert.equal(watchlist.trend, 'up')
  assert.deepEqual(detail.quality.unresolved, [])
  assert.deepEqual(detail.quality.shareChanges, [history.bars[300].tradingDate])
})

test('provider-declared adjustment cannot hide an unexplained split or certify volume continuity', () => {
  const history = { ...trendHistory({ factor: 5 }), adjustment: 'total-return-adjusted', adjustmentVerification: 'provider-declared' }
  assert.equal(both(history).detail.indicators, null)
  assert.deepEqual(ohlcvQuality(history).discontinuities, [history.bars[300].tradingDate])
  const prices = { ...trendHistory(), adjustment: 'total-return-adjusted', adjustmentVerification: 'provider-declared' }
  for (const bar of prices.bars.slice(300)) bar.volume *= 10
  const { detail } = both(prices)
  assert.equal(detail.quality.signalStatus, 'adjustment-unverified')
  assert.equal(detail.indicators.volume.ratio, null)
  assert.equal(detail.volume.unavailable, 'unverified-volume-adjustment')
  for (const zones of [detail.assessment.zones.support, detail.assessment.zones.resistance, detail.assessment.zones.testing]) {
    assert.ok(zones.every(zone => zone.volumeReactions === 0), 'pivot volume cannot bypass quality')
  }
})

test('non-observed ex-date is mapped to the next observed session before weekly aggregation', () => {
  const history = trendHistory({ factor: 1.01, at: 303 })
  history.corporateActions = verifiedActions(history, 'cash-dividend', 303)
  history.bars.splice(303, 1)
  const week = weeklyBars(history).find(week => week.status === 'corporate-action-unverified')
  assert.ok(week)
  assert.ok(!completedWeeklyBars(history).some(bar => bar.tradingDate === week.bar.tradingDate))
})

test('exact +/-30% KRX market gaps without share rebasing retain normal price analysis', () => {
  for (const ratio of [1.3, .7]) {
    const history = trendHistory()
    const scale = history.bars[299].close * ratio / history.bars[300].close
    for (const bar of history.bars.slice(300)) {
      for (const key of ['open', 'high', 'low', 'close']) bar[key] *= scale
    }
    assert.ok(Math.abs(history.bars[300].open / history.bars[299].close - ratio) < 1e-12)
    const { detail, watchlist } = both(history)
    assert.deepEqual(detail.quality.unresolved, [])
    assert.ok(detail.indicators)
    assert.notEqual(watchlist.trend, 'unavailable')
  }
})

test('empty corporate-action coverage cannot override contradictory price/share scaling evidence', () => {
  const history = trendHistory({ factor: 2 })
  history.corporateActions = verifiedActions(history)
  const { detail } = both(history)
  assert.equal(detail.indicators, null)
  assert.equal(detail.quality.volumeComparable, false)
  assert.deepEqual(detail.quality.unresolved, [history.bars[300].tradingDate])
  history.adjustment = 'total-return-adjusted'
  history.adjustmentVerification = 'verified'
  assert.equal(both(history).detail.indicators, null, 'contradictory rescaling also overrides a generic verified label')
  history.corporateActions = verifiedActions(history, 'capital-change')
  history.adjustment = 'total-return-adjusted'
  history.adjustmentVerification = 'verified'
  assert.equal(both(history).detail.indicators, null, 'other capital changes need event-specific adjustment evidence')
})

test('a provider-declared volume adjustment cannot certify comparable volume', () => {
  const history = { ...trendHistory(), adjustment: 'total-return-adjusted', adjustmentVerification: 'provider-declared',
    volumeAdjustment: 'split-adjusted', volumeAdjustmentVerification: 'provider-declared' }
  for (const bar of history.bars.slice(300)) bar.volume *= 10
  assert.equal(ohlcvQuality(history).volumeComparable, false)
  assert.equal(both(history).detail.indicators.volume.ratio, null)
  history.volumeAdjustmentVerification = 'verified'
  assert.equal(ohlcvQuality(history).volumeComparable, true)
})
