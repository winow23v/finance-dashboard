import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { listPreview } from './progressiveListModel.ts'

test('zero to six rows retain their ranking order and have no expansion', () => {
  for (let count = 0; count <= 6; count++) {
    const rows = Array.from({ length: count }, (_, index) => index + 1)
    assert.deepEqual(listPreview(rows, true), { remaining: 0, open: false, visible: rows })
  }
})

test('eight ranked rows show the first six, then all eight without reordering', () => {
  const rows = ['008', '004', '001', '007', '006', '003', '005', '002']
  assert.deepEqual(listPreview(rows, false), { remaining: 2, open: false, visible: rows.slice(0, 6) })
  assert.deepEqual(listPreview(rows, true), { remaining: 2, open: true, visible: rows })
})
