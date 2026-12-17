import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeIndex } from './marketJudgement.ts'

const series = (days, value) => Array.from({ length: days }, (_, i) => ({ at: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), value: value(i) }))
test('a steady rise and a steady fall read as such on every horizon', () => {
  assert.deepEqual(judgeIndex(series(500, i => 100 + i)).horizons.map(h => h.verdict), ['상승 우위', '상승 우위', '상승 우위'])
  assert.deepEqual(judgeIndex(series(500, i => 1000 - i)).horizons.map(h => h.verdict), ['하락 우위', '하락 우위', '하락 우위'])
})
test('short history withholds the longer horizons', () => {
  assert.deepEqual(judgeIndex(series(70, i => 100 + i)).horizons.map(h => h.verdict), ['상승 우위', '판단 유보', '판단 유보'])
  assert.equal(judgeIndex([]).date, null)
})
test('a flat series is mixed, not a direction', () => {
  assert.equal(judgeIndex(series(100, () => 100)).horizons[0].verdict, '혼조')
})
