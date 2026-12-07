import assert from 'node:assert/strict'
import { test } from 'node:test'
import { diagnoseFlowShock } from './flowShock.ts'

const bars = (closes, volume = 100) => closes.map((close, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, close, volume }))
const flows = (n, foreign, institution) => Array.from({ length: n }, (_, i) => ({ tradingDate: `d${i}`, foreign, institution, status: 'confirmed' }))

test('insufficient data is 판단 불가, never normal', () => {
  assert.equal(diagnoseFlowShock({ bars: bars([1, 2, 3]), flows: [] }).state, 'unknown')
})
test('steady uptrend with net buying is normal', () => {
  const closes = Array.from({ length: 80 }, (_, i) => 100 + i * 0.2)
  const r = diagnoseFlowShock({ bars: bars(closes), flows: flows(30, 10, 5) })
  assert.equal(r.state, 'normal'); assert.ok(r.evaluated >= 6)
})
test('sell-off with dual selling escalates and exposes values', () => {
  const closes = [...Array.from({ length: 70 }, (_, i) => 100 + i), ...[160, 150, 135, 120, 105, 90, 80, 70, 65, 60]]
  const b = bars(closes); b[b.length - 1].volume = 400
  const r = diagnoseFlowShock({ bars: b, flows: flows(30, -10, -10) })
  assert.ok(['caution', 'danger'].includes(r.state), r.state)
  const sig = r.signals.find(s => s.id === 'dual-sell')
  assert.equal(sig.state, 'triggered'); assert.equal(sig.value, 5)
})
test('provisional flows are excluded and short/lend/credit are separate signals', () => {
  const closes = Array.from({ length: 80 }, (_, i) => 100 - i * 0.3)
  const f = [...flows(30, 1, 1), { tradingDate: 'today', foreign: -999, institution: -999, status: 'provisional' }]
  const r = diagnoseFlowShock({ bars: bars(closes), flows: f,
    shortSelling: Array.from({ length: 30 }, (_, i) => ({ tradingDate: `s${i}`, volumeRate: i >= 25 ? 9 : 3 })),
    lending: Array.from({ length: 30 }, (_, i) => ({ tradingDate: `l${i}`, balanceQuantity: 100 + i * 2 })),
    credit: Array.from({ length: 30 }, (_, i) => ({ tradingDate: `c${i}`, balanceQuantity: 100 + i * 2 })) })
  assert.equal(r.signals.find(s => s.id === 'dual-sell').state, 'ok')
  for (const id of ['short-ratio', 'lending-up', 'credit-up-price-down']) assert.equal(r.signals.find(s => s.id === id).state, 'triggered', id)
})
