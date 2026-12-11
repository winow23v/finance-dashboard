import assert from 'node:assert/strict'
import { test } from 'node:test'
import { indicatorCoverage } from './indicatorCoverage.ts'
import { macdSeriesFor, rsiSeries } from './technicalIndicators.ts'

test('stated requirements match when the indicator functions first produce a value', () => {
  const closes = Array.from({ length: 40 }, (_, index) => 100 + Math.sin(index) * 5)
  const firstRsi = [14, 15, 16].find(count => rsiSeries(closes.slice(1, count).map((close, index) => close - closes[index])).length > 0)
  assert.equal(firstRsi, 15)
  const firstSignal = [33, 34, 35].find(count => macdSeriesFor(closes.slice(0, count)).signal.length > 0)
  assert.equal(firstSignal, 34)
  const rows = indicatorCoverage(34)
  assert.deepEqual(rows.filter(row => row.ready).map(row => row.label), ['EMA 20', 'RSI 14', 'MACD 12/26/9', '거래량 20일 평균'])
})
