import assert from 'node:assert/strict'
import test from 'node:test'
import { retryDelayMs } from './quoteRetry.ts'

test('passing failures are retried twice with backoff and never before Retry-After', () => {
  assert.equal(retryDelayMs({ status: 503 }, 0), 3000)
  assert.equal(retryDelayMs(new TypeError('network'), 1), 12000)
  assert.equal(retryDelayMs({ status: 429, retryAfterMs: 40000 }, 0), 40000)
  assert.equal(retryDelayMs({ status: 502 }, 0, 9000), 9000)
  assert.equal(retryDelayMs({ status: 503 }, 2), null)
})

test('refusals and cancellations are not retried', () => {
  for (const error of [{ status: 401 }, { status: 403 }, { status: 404 }, { name: 'AbortError' }, new Error('Invalid US stock history'), undefined]) {
    assert.equal(retryDelayMs(error, 0), null)
  }
})
