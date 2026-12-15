// Route layer of the journal: the member id comes from the token, bodies are validated, answers map to status codes.
// The functions themselves are rehearsed in ops/supabase/journal/rehearse-202612190001.sql (native PostgreSQL).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createMembership } from './membership-provider.mjs'
import { buildApp } from './server.mjs'

const admin = '00000000-0000-4000-8000-000000000001'
const alice = '00000000-0000-4000-8000-000000000002'
const users = { admin, alice }
const auth = token => ({ authorization: 'Bearer ' + token + '.' + Buffer.from(JSON.stringify({
  sub: users[token], iss: 'https://example.supabase.co/auth/v1', aud: 'authenticated', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 600,
})).toString('base64url') + '.signature' })

let calls = [], answer = { entries: [], total: 0, hasMore: false }, down = false
const membership = createMembership({
  url: 'https://example.supabase.co', publicKey: 'sb_publishable_fixture-public', secretKey: 'sb_secret_fixture-server', adminId: admin,
  fetchImpl: async (url, request) => {
    if (url.pathname === '/auth/v1/user') {
      const name = request.headers.Authorization.split(' ')[1].split('.')[0]
      return Response.json({ id: users[name], email: name + '@example.test', email_confirmed_at: '2026-01-01', app_metadata: { provider: 'google' } })
    }
    if (url.pathname === '/rest/v1/finance_members') return Response.json([{ user_id: url.searchParams.get('user_id').slice(3), email: 'x@example.test', status: 'approved' }])
    const operation = /^\/rest\/v1\/rpc\/finance_journal_(list|save|delete)$/.exec(url.pathname)?.[1]
    assert.ok(operation, url.pathname)
    if (down) return Response.json({}, { status: 404 })
    calls.push({ operation, args: JSON.parse(request.body) })
    return Response.json(typeof answer === 'function' ? answer(operation) : answer)
  },
})
const app = await buildApp({ logger: false, membership, memberRateLimit: 10_000 })
let address = 0
const request = (user, method, url, payload) => app.inject({ url, method, payload, headers: user ? auth(user) : {}, remoteAddress: `10.9.${address >> 8 & 255}.${address++ & 255}` })
const entry = { id: randomUUID(), revision: 1, accountKind: 'real', title: 't' }
test.after(() => app.close())

test('the journal needs a signed-in approved member and the id is the token\'s', async () => {
  assert.equal((await request(undefined, 'GET', '/api/v1/journal')).statusCode, 401)
  calls = []; answer = { entries: [entry], total: 1, hasMore: false }
  const response = await request('alice', 'GET', '/api/v1/journal?q=abc&limit=10&accountKind=paper')
  assert.equal(response.statusCode, 200)
  assert.deepEqual(calls[0].args, { member_id: alice, filter: { q: 'abc', limit: 10, accountKind: 'paper' } })
  // A member id in the request is refused, never forwarded.
  assert.equal((await request('alice', 'GET', '/api/v1/journal?member_id=' + admin)).statusCode, 400)
})

test('create and update forward the validated entry; wrong shapes never reach the database', async () => {
  calls = []; answer = { entry }
  const requestId = randomUUID()
  assert.equal((await request('alice', 'POST', '/api/v1/journal', { requestId, entry: { accountKind: 'real', title: '한 줄', tags: ['a'] } })).statusCode, 200)
  assert.deepEqual([calls[0].operation, calls[0].args.member_id, calls[0].args.action, calls[0].args.request], ['save', alice, 'create', requestId])
  const bad = [{ accountKind: 'other' }, { accountKind: 'real', title: 5 }, { accountKind: 'real', note: 'x'.repeat(2001) }, { accountKind: 'real', tags: Array(9).fill('t') },
    { accountKind: 'real', userId: admin }, { accountKind: 'real', symbol: 'lower' }, { accountKind: 'real', basisDate: '2026-1-1' }, { accountKind: 'real', tradeId: 'x' }]
  for (const body of bad) assert.equal((await request('alice', 'POST', '/api/v1/journal', { requestId: randomUUID(), entry: body })).statusCode, 400, JSON.stringify(body))
  assert.equal((await request('alice', 'POST', '/api/v1/journal', { requestId: 'x', entry: { accountKind: 'real', title: 'a' } })).statusCode, 400)
  assert.equal(calls.length, 1)
  const patched = await request('alice', 'PATCH', '/api/v1/journal/' + entry.id, { revision: 1, entry: { accountKind: 'real', title: '수정' } })
  assert.equal(patched.statusCode, 200)
  assert.deepEqual([calls[1].args.action, calls[1].args.target, calls[1].args.expected], ['update', entry.id, 1])
})

test('refusals keep their status; delete needs the revision; a missing store is "unavailable"', async () => {
  for (const [error, status] of [['ENTRY_NOT_FOUND', 404], ['TRADE_NOT_FOUND', 404], ['REVISION_CONFLICT', 409], ['JOURNAL_LIMIT', 409], ['EMPTY_ENTRY', 400], ['FUTURE_DATE', 400]]) {
    answer = { error }
    const response = await request('alice', 'POST', '/api/v1/journal', { requestId: randomUUID(), entry: { accountKind: 'paper', title: 'x' } })
    assert.deepEqual([response.statusCode, response.json().code], [status, error])
  }
  answer = { error: 'SOMETHING_NEW' }
  assert.equal((await request('alice', 'POST', '/api/v1/journal', { requestId: randomUUID(), entry: { accountKind: 'paper', title: 'x' } })).statusCode, 503)
  assert.equal((await request('alice', 'DELETE', '/api/v1/journal/' + entry.id)).statusCode, 400)
  answer = { deleted: true }
  assert.equal((await request('alice', 'DELETE', `/api/v1/journal/${entry.id}?revision=2`)).statusCode, 200)
  down = true
  const response = await request('alice', 'GET', '/api/v1/journal')
  assert.deepEqual([response.statusCode, response.json().code], [503, 'JOURNAL_UNAVAILABLE'])
  down = false
})
