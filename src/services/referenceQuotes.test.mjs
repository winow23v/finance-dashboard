import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatReferencePrice, parseReferenceQuotes } from './referenceQuotesParse.ts'

const row = { symbol: 'XAU', name: '금', price: 3691.9, currency: 'USD', unit: 'troy-oz', observedAt: '2026-12-18T00:13:38Z' }
test('malformed rows and groups are dropped, an unavailable group shows no rows', () => {
  const groups = parseReferenceQuotes({ groups: [
    { id: 'metals', label: '귀금속', source: 'gold-api.com', status: 'live', collectedAt: '2026-12-18T00:14:00Z', rows: [row, { ...row, symbol: 'X', price: 0 }, { ...row, currency: 'EUR' }, null] },
    { id: 'crypto', label: '가상자산', source: 'Upbit', status: 'unavailable', collectedAt: null, rows: [row] },
    { id: 'other', label: '?', source: '?', status: 'live', rows: [] }] })
  assert.deepEqual(groups.map(group => [group.id, group.rows.length]), [['metals', 1], ['crypto', 0]])
  assert.throws(() => parseReferenceQuotes({}))
})
test('prices are formatted per currency', () => {
  assert.equal(formatReferencePrice({ price: 3691.9, currency: 'USD' }), '$3,691.90')
  assert.equal(formatReferencePrice({ price: 130_000_000, currency: 'KRW' }), '130,000,000원')
})
