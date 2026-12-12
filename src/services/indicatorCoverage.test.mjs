import assert from 'node:assert/strict'
import { test } from 'node:test'
import { indicatorCoverage } from './indicatorCoverage.ts'
import { analyzeDailyHistory } from './technicalAnalysis.ts'
import { analysisSource, trendHistory, verifiedActions } from './test-fixtures/corporateActions.mjs'

function coverage(history, options) {
  return indicatorCoverage(analyzeDailyHistory(history, { ...analysisSource, ...options }))
}

test('all nine windows match the first calculated value, including the MACD signal', () => {
  const full = trendHistory({ count: 365 })
  full.corporateActions = verifiedActions(full)
  const { rows, readyCount } = coverage(full)
  assert.equal(readyCount, 9)
  for (const { label, bars } of rows) {
    for (const count of [bars - 1, bars]) {
      const result = coverage({ ...full, bars: full.bars.slice(0, count) })
      const item = result.rows.find(row => row.label === label)
      assert.equal(item.ready, count === bars, label)
      assert.equal(item.unavailable, count === bars ? null : `필요 ${bars}봉 · 부족 1봉`)
    }
  }
})

test('raw KRX bars support price indicators but do not imply comparable volume', () => {
  const data = trendHistory({ count: 60 })
  const { rows, readyCount } = coverage(data)
  assert.equal(readyCount, 4)
  assert.deepEqual(rows.filter(row => row.ready).map(row => row.label), ['EMA 20', 'EMA 50', 'RSI 14', 'MACD 12/26/9'])
  assert.ok(rows.slice(-2).every(row => row.unavailable === '거래량 조정 기준 미확인'))
  data.corporateActions = verifiedActions(data)
  assert.ok(coverage(data, { volumeAvailable: false }).rows.slice(-2).every(row => row.unavailable === '거래량 미제공'))
  for (const bar of data.bars) bar.volume = 0
  assert.equal(coverage(data).readyCount, 6, 'zero is a calculated average')
})

test('reference and quality failures never count enough bars as calculated', () => {
  const data = trendHistory({ count: 400 })
  for (const result of [coverage(data, { aligned: false }), coverage({ ...data, completeness: 'missing-observations' })]) {
    assert.equal(result.readyCount, 0)
    assert.ok(result.rows.every(row => row.unavailable && !row.unavailable.includes('부족')))
  }
})

test('only consecutive observations since the last price break count', () => {
  const result = coverage(trendHistory({ count: 320, factor: 2 }))
  assert.equal(result.available, 20)
  assert.deepEqual(result.rows.filter(row => row.ready).map(row => row.label), ['EMA 20', 'RSI 14'])
  assert.equal(result.rows.find(row => row.label === 'SMA 365').unavailable, '필요 365봉 · 부족 345봉')
})
