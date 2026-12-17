import assert from 'node:assert/strict'
import { test } from 'node:test'
import { monthEvents, newYorkTimeInKst } from './marketEvents.ts'

test('closures come from the kept calendars and expiries are marked as computed', () => {
  const december = monthEvents('2026-12')
  assert.ok(december.some(event => event.date === '2026-12-25' && event.market === 'KR' && event.certainty === 'confirmed'))
  assert.equal(december.find(event => event.market === 'KR' && event.kind === 'expiry').date, '2026-12-10')
  assert.equal(december.find(event => event.market === 'US' && event.kind === 'expiry').date, '2026-12-18')
  assert.ok(december.filter(event => event.kind === 'expiry').every(event => event.certainty === 'expected'))
})
test('an expiry on a holiday moves to the previous trading day', () => {
  assert.equal(monthEvents('2026-06').find(event => event.market === 'US' && event.kind === 'expiry').date, '2026-06-18')
})
test('years without a kept calendar list nothing for that market', () => {
  assert.ok(monthEvents('2027-03').every(event => event.market === 'US'))
  assert.deepEqual(monthEvents('2028-03'), [])
})
test('US times are read in KST with daylight saving', () => {
  assert.equal(newYorkTimeInKst('2026-12-18', 16), '익일 06:00 KST (현지 16:00)')
  assert.equal(newYorkTimeInKst('2026-07-17', 16), '익일 05:00 KST (현지 16:00)')
})
