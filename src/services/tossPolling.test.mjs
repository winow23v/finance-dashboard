import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LEASE_SAFE_MS, QUIET_POLLS_BEFORE_SLOWING, nextPollDelay } from './tossPolling.ts'

const quote = (live, ageMs) => ({ live, trade: ageMs === null ? null : { ageMs } })
const quiet = QUIET_POLLS_BEFORE_SLOWING

test('fast while something trades; fast for the first polls while the socket may still be connecting; then the lease-safe cadence', () => {
  assert.equal(nextPollDelay(3000, [quote(true, 800)], 0), 3000)
  assert.equal(nextPollDelay(3000, [quote(true, 800)], 99), 3000, 'a recent trade always keeps the fast cadence')
  assert.equal(nextPollDelay(5000, [quote(false, null)], quiet - 1), 5000)
  assert.equal(nextPollDelay(3000, [quote(true, 90_000)], quiet), LEASE_SAFE_MS, 'connected but no recent trade (closed market)')
  assert.equal(nextPollDelay(3000, [quote(false, 120_000)], quiet), LEASE_SAFE_MS)
  assert.equal(nextPollDelay(3000, [], quiet), LEASE_SAFE_MS)
})

test('a refused or failed poll slows down at once, the lease is never allowed to lapse, slower callers keep their cadence', () => {
  assert.equal(nextPollDelay(3000, null, 0), LEASE_SAFE_MS)
  assert.ok(LEASE_SAFE_MS + 8_000 < 20_000, 'slow answer (8 s request timeout) after the poll start still renews the 20 s watch lease in time')
  assert.equal(nextPollDelay(30_000, [quote(true, 1)], 0), 30_000)
})
