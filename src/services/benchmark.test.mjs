import assert from 'node:assert/strict'
import test from 'node:test'
import { addSnapshot, cumulativeReturns, netInvested } from './benchmark.ts'

const snap = (date, value, KRW, kospi = 100) => ({ date, value, invested: { KRW, USD: 0 }, kospi })

test('money added between saved days is not counted as a return', () => {
  const rows = [snap('2026-12-01', 1000, 1000), snap('2026-12-02', 2100, 2000, 110)]
  const [first, second] = cumulativeReturns(rows, null)
  assert.deepEqual([first.account, first.kospi], [0, 0])
  assert.ok(Math.abs(second.account - 10) < 1e-9 && Math.abs(second.kospi - 10) < 1e-9)
})

test('one row per trading day, and an older day never rewrites history', () => {
  const rows = addSnapshot([snap('2026-12-02', 1, 1)], snap('2026-12-02', 2, 1))
  assert.deepEqual(rows.map(row => row.value), [2])
  assert.deepEqual(addSnapshot(rows, snap('2026-12-01', 3, 1)).map(row => row.date), ['2026-12-02'])
  assert.deepEqual(netInvested([{ id: 'a', side: 'buy', quantity: 2, price: 10, fee: 1, currency: 'KRW' },
    { id: 'b', side: 'sell', quantity: 1, price: 12, fee: 1, currency: 'KRW' }]), { KRW: 10, USD: 0 })
})
