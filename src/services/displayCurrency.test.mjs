import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canConvertPrice, formatDisplayPrice, pricePair } from './displayCurrency.ts'

const basis = { rate: 1342.947, observationDate: '2026-12-18' }
test('same rate switches principal and secondary without changing native value', () => {
  const won = pricePair(132.28, 'USD', 'KRW', basis)
  assert.equal(formatDisplayPrice(won.main), '177,645원')
  assert.equal(formatDisplayPrice(won.secondary), '$132.28')
  const usd = pricePair(177645, 'KRW', 'USD', basis)
  assert.equal(formatDisplayPrice(usd.main), '$132.28')
  assert.equal(formatDisplayPrice(usd.secondary), '177,645원')
  assert.equal(usd.secondary.value, 177645)
})
test('unknown, missing, zero and undated rates never switch native currency', () => {
  for (const candidate of [undefined, {}, { ...basis, rate: 0 }, { ...basis, rate: Number.NaN }, { ...basis, observationDate: null }]) {
    assert.equal(canConvertPrice(candidate), false)
    assert.deepEqual(pricePair(132.28, 'USD', 'KRW', candidate), { main: { value: 132.28, currency: 'USD', converted: false }, secondary: null })
  }
  for (const currency of ['JPY', 'pt', undefined]) assert.equal(pricePair(132.28, currency, 'KRW', basis), null)
  for (const value of [null, NaN, Infinity, -1]) assert.equal(pricePair(value, 'USD', 'KRW', basis), null)
})
test('an earlier published basis remains usable and is not replaced by a guessed rate', () => {
  const pair = pricePair(2, 'USD', 'KRW', { ...basis, delayed: true })
  assert.equal(pair.main.value, 2 * basis.rate)
  assert.equal(formatDisplayPrice(pricePair(.0025, 'USD', 'USD').main), '$0.0025')
})
