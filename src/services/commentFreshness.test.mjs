import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commentOutdated } from './commentFreshness.ts'

test('a comment is outdated only by an annual report filed after it was written, not by the age of its sources', () => {
  const written = { generatedAt: '2026-12-10T06:00:00.000Z', sourceDate: '2025-09-29' }
  assert.equal(commentOutdated(written, '2026-03-19'), false)
  assert.equal(commentOutdated(written, '2027-03-15'), true)
  assert.equal(commentOutdated(written, null), false)
  assert.equal(commentOutdated(undefined, '2027-03-15'), false)
})
