import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildBriefing } from './stockBriefing.ts'

const display = { unit: 'USD' }
const analysis = (over = {}, indicators = {}) => ({
  source: { aligned: true },
  assessment: { trend: 'up', risks: [], zones: { structureAvailable: true, support: [{ low: 90, high: 95 }], resistance: [], breakUp: null, breakDown: null }, ...over },
  indicators: { rsi14: 60, macd: { histogram: 1 }, volume: { ratio: 1.8, spike: true }, ema: { 20: 110, 50: 105, 100: 100, 200: 90 }, ...indicators },
})

test('wording follows the analysis it is given', () => {
  const result = buildBriefing(analysis(), display)
  assert.equal(result.headline, '상승 추세 · 거래량 급증 확인')
  assert.match(result.text, /상승 배열/)
  assert.equal(result.tone, 'up')
})
test('trend against momentum is mixed, never a one-sided call', () => {
  const result = buildBriefing(analysis({}, { rsi14: 40, macd: { histogram: -1 } }), display)
  assert.match(result.headline, /^혼조/)
  assert.match(result.text, /단정하기 어렵습니다/)
})
test('missing data makes no trend claim', () => {
  for (const value of [{ source: { aligned: true }, assessment: null, indicators: null }, analysis({ trend: 'unavailable' })]) {
    const result = buildBriefing(value, display)
    assert.equal(result.headline, '판단 제한')
    assert.doesNotMatch(result.text, /배열입니다/)
  }
  assert.doesNotMatch(buildBriefing(analysis({}, { ema: { 20: 110, 50: 105, 100: null, 200: null } }), display).text, /상승 배열/)
})
test('no recommendation or probability language', () => {
  for (const trend of ['up', 'down', 'sideways', 'turn-up', 'turn-down']) {
    const result = buildBriefing(analysis({ trend }), display)
    assert.doesNotMatch(JSON.stringify(result), /매수|매도|확률|목표 수익|예상 수익/)
  }
})
