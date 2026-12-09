import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decideGate } from './memberGate.ts'

const approved = { userId: 'u1', status: 'approved' }

test('an approved member keeps the dashboard through a timeout, a network error or a 5xx', () => {
  for (const httpStatus of [undefined, 500, 503, 429]) {
    const decision = decideGate(approved, { ok: false, httpStatus })
    assert.equal(decision.member, approved)
    assert.equal(decision.invalidate, false)
    assert.equal(decision.error, '')
  }
})

test('a 401 removes the member and discards member data', () => {
  assert.deepEqual(decideGate(approved, { ok: false, httpStatus: 401 }), { member: undefined, invalidate: true, error: 'session' })
})

test('a status other than approved removes access and discards member data', () => {
  for (const status of ['pending', 'rejected', 'suspended']) {
    const session = { userId: 'u1', status }
    assert.deepEqual(decideGate(approved, { ok: true, session }), { member: session, invalidate: true, error: '' })
  }
})

test('a successful check of an approved member changes nothing else', () => {
  const next = { userId: 'u1', status: 'approved' }
  assert.deepEqual(decideGate(approved, { ok: true, session: next }), { member: next, invalidate: false, error: '' })
})

test('before the first success a failure shows the unavailable message and nothing is trusted', () => {
  assert.deepEqual(decideGate(undefined, { ok: false, httpStatus: 503 }), { member: undefined, invalidate: true, error: 'unavailable' })
  assert.deepEqual(decideGate({ userId: 'u1', status: 'pending' }, { ok: false }), { member: undefined, invalidate: true, error: 'unavailable' })
})
