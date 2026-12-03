import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeDailyHistory } from './technicalAnalysis.ts'
import { summarizeWatchlistHistory } from './watchlistAnalysis.ts'
import { calculatePriceReturns, calculateTechnicalIndicators, completedWeeklyBars, ohlcvQuality,
  technicalChartSeries, technicalDivergences, technicalQualityMessage, weeklyBars } from './technicalIndicators.ts'
import { technicalRisk } from './technicalRisk.ts'
import { analysisSource, krxResponse, trendHistory, verifiedActions, marketMoveHistory, usResponse, shareChangeHistory } from './test-fixtures/corporateActions.mjs'

function both(history) {
  const detail = analyzeDailyHistory(history, { ...analysisSource, market: history.currency === 'USD' ? 'US' : 'KR' })
  const watchlist = summarizeWatchlistHistory(history.currency === 'USD' ? usResponse(history) : krxResponse(history))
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
  test(`${name}: excludes the discontinuity from every signal and restarts only on post-event bars`, () => {
    const history = trendHistory({ factor })
    const unchanged = structuredClone(history)
    const { detail, watchlist } = both(history)
    assert.equal(watchlist.trend, 'unavailable')
    assert.ok(watchlist.rsi > 90, 'post-event RSI must not retain the artificial split loss')
    const expectedEma20 = history.bars.slice(300).reduce((sum, bar) => sum + bar.close, 0) / 20
    assert.ok(Math.abs(detail.indicators.ema[20] - expectedEma20) < 1e-8)
    assert.equal(detail.quality.signalStatus, 'indicator-unreliable')
    assert.equal(detail.quality.priceStatus, 'suspected-corporate-action')
    assert.deepEqual(detail.quality.events, [], 'price gaps never confirm an action')
    assert.deepEqual(detail.quality.unresolved, [history.bars[300].tradingDate])
    assert.equal(detail.quality.signalsAllowed, false, 'full-history calculations stay prohibited')
    assert.equal(detail.period.from, history.bars[300].tradingDate)
    assert.equal(detail.period.observations, 20)
    for (const section of ['direction', 'strength', 'volume', 'supportResistance', 'divergence', 'scenarios']) {
      assert.equal(detail[section].value, null, section)
    }
    assert.equal(detail.assessment.trend, 'unavailable')
    assert.equal(detail.plan.entry.mode, 'unavailable')
    for (const period of [50, 100, 200]) assert.equal(detail.indicators.ema[period], null)
    assert.equal(detail.indicators.sma[365], null)
    assert.deepEqual(technicalDivergences(history), [])
    assert.ok(Object.values(calculatePriceReturns(history)).every(value => value === null))
    const points = technicalChartSeries(history)
    assert.equal(points.at(-1).close, history.bars.at(-1).close)
    for (const key of ['ema50', 'ema100', 'ema200', 'sma365', 'volume20', 'volume50', 'macd', 'signal']) {
      assert.ok(points.slice(300).every(point => point[key] === null), key)
    }
    assert.ok(points.slice(300, 319).every(point => point.ema20 === null))
    assert.equal(points.at(-1).ema20, detail.indicators.ema[20])
    assert.equal(points.at(-1).rsi, detail.indicators.rsi14)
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
    assert.equal(detail.indicators.ema[200], null)
    assert.equal(detail.quality.analysisFrom, history.bars[300].tradingDate)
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
    assert.equal(detail.quality.signalsAllowed, adjustment === 'total-return-adjusted')
    assert.equal(detail.period.observations, adjustment === 'total-return-adjusted' ? 320 : 20)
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
  assert.equal(both(history).detail.quality.signalsAllowed, false, 'without evidence full-history calculations remain restricted')
  assert.equal(both(history).detail.indicators.ema[200], null)
})

test('partial event coverage and unavailable price basis cannot certify continuity', () => {
  const history = trendHistory({ factor: 5 })
  history.corporateActions = verifiedActions(history)
  history.corporateActions.from = history.bars[301].tradingDate
  assert.equal(both(history).detail.quality.signalsAllowed, false)
  assert.equal(both(history).detail.indicators.ema[200], null)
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
  assert.equal(original.indicators.ema[200], null)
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
  assert.equal(both(history).detail.quality.signalsAllowed, false)
  assert.equal(both(history).detail.indicators.ema[200], null)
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
  assert.equal(detail.indicators.ema[200], null)
  assert.equal(detail.quality.volumeComparable, false)
  assert.deepEqual(detail.quality.unresolved, [history.bars[300].tradingDate])
  history.adjustment = 'total-return-adjusted'
  history.adjustmentVerification = 'verified'
  assert.equal(both(history).detail.quality.signalsAllowed, false, 'contradictory rescaling also overrides a generic verified label')
  history.corporateActions = verifiedActions(history, 'capital-change')
  history.adjustment = 'total-return-adjusted'
  history.adjustmentVerification = 'verified'
  assert.equal(both(history).detail.quality.signalsAllowed, false, 'other capital changes need event-specific adjustment evidence')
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

for (const factor of [1.1, 1.05, .95]) {
  test(`small ${factor}:1 share/price counter-movement retains its date warning and cannot contaminate long signals`, () => {
    const history = trendHistory({ factor })
    const unchanged = structuredClone(history)
    const { detail, watchlist } = both(history)
    const date = history.bars[300].tradingDate
    assert.deepEqual(detail.quality.discontinuities, [date])
    assert.deepEqual(detail.quality.unresolved, [date])
    assert.deepEqual(detail.quality.events, [], 'a heuristic is not an official action')
    assert.ok(technicalQualityMessage(detail.quality).includes(date))
    assert.ok(technicalQualityMessage(detail.quality).includes('확정하지 않습니다'))
    assert.equal(detail.indicators.ema[200], null)
    assert.equal(watchlist.trend, 'unavailable')
    assert.ok(watchlist.rsi > 90)
    assert.deepEqual(history, unchanged)
    const weeks = weeklyBars(history)
    assert.ok(weeks.some(week => week.status === 'corporate-action-unverified'))
    assert.ok(!completedWeeklyBars(history).some(bar => weeks.some(week => week.status === 'corporate-action-unverified' && week.bar.tradingDate === bar.tradingDate)))
  })
}

test('routine small share-count changes with opposite price moves retain full price calculations and warnings', () => {
  for (const [shareRatio, priceRatio] of [[1.001, .999], [1.005, .995], [1.01, .99], [.99, 1.01], [1.049, 1 / 1.049]]) {
    const history = shareChangeHistory({ shareRatio, priceRatio })
    const unchanged = structuredClone(history)
    const reference = structuredClone(history)
    for (const bar of reference.bars) bar.listedShares = 1000000
    const { detail, watchlist } = both(history)
    const date = history.bars[300].tradingDate
    assert.deepEqual(detail.quality.issues, [])
    assert.deepEqual(detail.quality.shareChanges, [date])
    assert.deepEqual(detail.quality.unresolved, [])
    assert.deepEqual(detail.quality.priceBreaks, [])
    assert.ok(detail.quality.signalsAllowed)
    assert.ok(technicalQualityMessage(detail.quality).includes(date))
    assert.ok(technicalQualityMessage(detail.quality).includes('기업행위 확정 아님'))
    assert.equal(detail.period.observations, 320)
    assert.equal(watchlist.trend, summarizeWatchlistHistory(krxResponse(reference)).trend)
    assert.notEqual(watchlist.trend, 'unavailable')
    assert.deepEqual(detail.indicators, calculateTechnicalIndicators(reference), 'identical actual prices must retain every price indicator')
    assert.deepEqual(calculatePriceReturns(history), calculatePriceReturns(reference))
    assert.ok(Object.values(calculatePriceReturns(history)).every(value => value !== null))
    assert.ok(weeklyBars(history).every(week => week.status !== 'corporate-action-unverified'))
    assert.equal(technicalChartSeries(history).at(-1).ema200, detail.indicators.ema[200])
    assert.deepEqual(history, unchanged)
  }
})

test('frequent tiny share-count updates cannot repeatedly truncate a normal 400-bar price history', () => {
  const history = trendHistory({ count: 400 })
  for (let at = 10; at < 400; at += 10) {
    const scale = history.bars[at - 1].close * .9999 / history.bars[at].open
    for (const bar of history.bars.slice(at)) {
      bar.listedShares += 100
      for (const key of ['open', 'high', 'low', 'close']) bar[key] *= scale
    }
  }
  const reference = structuredClone(history)
  for (const bar of reference.bars) bar.listedShares = 1000000
  const { detail } = both(history)
  assert.equal(detail.quality.shareChanges.length, 39)
  assert.deepEqual(detail.quality.priceBreaks, [])
  assert.equal(detail.period.observations, 400)
  assert.deepEqual(detail.indicators, calculateTechnicalIndicators(reference))
  assert.ok(detail.indicators.sma[365] !== null)
  assert.ok(Object.values(calculatePriceReturns(history)).every(value => value !== null))
})

test('official small actions and unexplained large price gaps still restrict history below the share heuristic floor', () => {
  for (const type of ['split', 'reverse-split', 'capital-change', 'cash-dividend']) {
    const history = shareChangeHistory()
    history.corporateActions = verifiedActions(history, type)
    const { detail } = both(history)
    assert.equal(detail.quality.events.length, 1)
    assert.deepEqual(detail.quality.priceBreaks, [history.bars[300].tradingDate])
    assert.equal(detail.period.observations, 20)
    assert.equal(detail.indicators.ema[200], null)
    assert.ok(Object.values(calculatePriceReturns(history)).every(value => value === null))
    assert.ok(weeklyBars(history).some(week => week.status === 'corporate-action-unverified'))
  }
  const history = shareChangeHistory({ priceRatio: .65 })
  assert.deepEqual(ohlcvQuality(history).unresolved, [history.bars[300].tradingDate])
})

test('verified genuine US -35% crash and +45% rally retain complete price analysis', () => {
  for (const ratio of [.65, 1.45]) {
    const history = marketMoveHistory({ ratio })
    history.corporateActions = verifiedActions(history)
    const { detail, watchlist } = both(history)
    assert.equal(detail.quality.signalsAllowed, true)
    assert.deepEqual(detail.quality.priceBreaks, [])
    assert.equal(detail.period.observations, 400)
    assert.notEqual(watchlist.trend, 'unavailable')
    assert.ok(detail.indicators.ema[200] !== null)
    assert.ok(Object.values(calculatePriceReturns(history)).every(value => value !== null))
  }
})

test('old unexplained US -35%/+45% gaps restart recursive seeds and leave recent returns usable', () => {
  for (const ratio of [.65, 1.45]) {
    const history = marketMoveHistory({ ratio })
    const { detail, watchlist } = both(history)
    assert.equal(detail.quality.signalsAllowed, false)
    assert.equal(detail.quality.signalStatus, 'indicator-unreliable')
    assert.equal(detail.period.from, history.bars[100].tradingDate)
    assert.equal(detail.period.observations, 300)
    assert.ok(detail.indicators.ema[200] !== null)
    assert.equal(detail.indicators.sma[365], null)
    assert.ok(watchlist.rsi !== null)
    assert.ok(Object.values(calculatePriceReturns(history)).every(value => value !== null))
    const differentPrefix = structuredClone(history)
    for (const bar of differentPrefix.bars.slice(0, 100)) for (const key of ['open', 'high', 'low', 'close']) bar[key] *= 10
    assert.deepEqual(calculateTechnicalIndicators(differentPrefix), detail.indicators, 'pre-boundary prices cannot enter the restarted seeds')
    assert.equal(technicalChartSeries(history).at(-1).ema200, detail.indicators.ema[200])
  }
})

test('recent unknown gaps restrict only returns crossing the boundary and respect each indicator warmup', () => {
  const history = marketMoveHistory({ at: 350 })
  const { detail } = both(history)
  assert.equal(detail.period.observations, 50)
  assert.ok(detail.indicators.ema[20] !== null)
  assert.ok(detail.indicators.ema[50] !== null)
  assert.equal(detail.indicators.ema[100], null)
  assert.equal(detail.indicators.ema[200], null)
  assert.ok(detail.indicators.rsi14 !== null)
  assert.ok(detail.indicators.macd.signal !== null)
  const returns = calculatePriceReturns(history)
  assert.ok(returns[1] !== null)
  assert.equal(returns[3], null)
  assert.equal(returns[6], null)
  const chart = technicalChartSeries(history)
  assert.ok(chart.slice(350, 369).every(bar => bar.ema20 === null))
  assert.ok(chart.slice(350, 383).every(bar => bar.signal === null))
})

test('price breakout remains visible while raw volume, missing volume evidence and verified confirmation stay separate', () => {
  const history = trendHistory()
  const last = history.bars.at(-1)
  const prior = history.bars.at(-2)
  last.open = prior.close
  last.close = last.high = prior.high * 1.05
  last.low = Math.min(last.low, last.open)
  last.volume = 100000
  const limited = both(history).detail
  assert.equal(limited.indicators.volume.reported, last.volume)
  assert.equal(limited.indicators.volume.ratio, null)
  assert.equal(limited.plan.entry.priceBreakout, true)
  assert.equal(limited.plan.entry.volumeConfirmation, 'unavailable')
  assert.equal(limited.plan.entry.breakoutPassed, false)
  assert.ok(!technicalRisk(limited.assessment, limited.indicators, false).signals.includes('거래량 확인 부족'))
  history.volumeAdjustment = 'split-adjusted'
  history.volumeAdjustmentVerification = 'verified'
  const verified = both(history).detail
  assert.equal(verified.plan.entry.priceBreakout, true)
  assert.equal(verified.plan.entry.volumeConfirmation, 'confirmed')
  assert.equal(verified.plan.entry.breakoutPassed, true)
  last.volume = 10000
  const noSpike = both(history).detail
  assert.equal(noSpike.plan.entry.priceBreakout, true)
  assert.equal(noSpike.plan.entry.volumeConfirmation, 'not-confirmed')
  assert.equal(noSpike.plan.entry.breakoutPassed, false)
})

test('lack of volume basis is a completeness limit and cannot create a risk signal on flat prices', () => {
  const history = trendHistory()
  for (const bar of history.bars) Object.assign(bar, { open: 100, high: 101, low: 99, close: 100, volume: 1000 })
  const { detail } = both(history)
  const risk = technicalRisk(detail.assessment, detail.indicators, false)
  assert.equal(detail.indicators.volume.reported, 1000)
  assert.equal(risk.volumeEvidence, 'unverified')
  assert.equal(risk.incomplete, true)
  assert.deepEqual(risk.signals, [])
  assert.equal(risk.status, '현재 감지된 주요 기술적 위험 신호 없음')
})
