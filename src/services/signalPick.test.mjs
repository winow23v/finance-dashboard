import assert from 'node:assert/strict'
import test from 'node:test'
import { pickSignalRows } from './signalPick.ts'

const row = (s, sig) => ({ s, sig })
const pick = (rising, falling) => pickSignalRows(rising, falling, item => item.s, 4).map(item => item.s + ':' + item.sig)

test('a risk keeps its place when its stock also has a rise outside the list', () => {
  const rising = ['A', 'B', 'C', 'D', 'E'].map(s => row(s, 'up'))
  assert.deepEqual(pick(rising, [row('E', 'risk')]), ['A:up', 'B:up', 'C:up', 'E:risk'])
  assert.deepEqual(pick(rising, [row('A', 'risk')]), ['B:up', 'C:up', 'D:up', 'A:risk'])
})

test('one row per stock, filled with further risks when rises are few', () => {
  assert.deepEqual(pick([row('A', 'up'), row('A', 'up2')], [row('B', 'risk'), row('A', 'risk'), row('C', 'risk')]), ['A:up', 'B:risk', 'C:risk'])
  assert.deepEqual(pick([], []), [])
})
