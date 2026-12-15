import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server, transport
before(async () => {
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, ws: false, watch: null } })
  transport = await server.ssrLoadModule('/src/services/memberTransport.ts')
})
after(() => server.close())

function countFetch(run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url) => { calls.push(String(url)); return new Response('{}', { status: 200 }) }
  return run(calls).finally(() => { globalThis.fetch = original })
}

test('owner-only Toss routes never reach the network for a member who is not the owner', async () => {
  await countFetch(async calls => {
    transport.setMemberSession('a.b.c', 'user-1')
    transport.setMemberOwner(false)
    const response = await transport.fetchMemberApi('/api/v1/toss/stream/latest?v=1')
    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { code: 'ADMIN_REQUIRED' })
    assert.deepEqual(calls, [])
    await transport.fetchMemberApi('/api/v1/watchlist')
    assert.equal(calls.length, 1, 'other routes are untouched')
  })
})

test('the owner reaches the Toss routes; losing the session or switching account removes that right', async () => {
  await countFetch(async calls => {
    transport.setMemberSession('a.b.c', 'owner-1')
    transport.setMemberOwner(true)
    assert.equal((await transport.fetchMemberApi('/api/v1/toss/quotes?symbols=005930')).status, 200)
    assert.equal(calls.length, 1)
    transport.setMemberSession('a.b.c', 'user-2') // another account
    assert.equal((await transport.fetchMemberApi('/api/v1/toss/quotes?symbols=005930')).status, 403)
    transport.setMemberOwner(true)
    transport.invalidateMemberData() // access lost
    assert.equal((await transport.fetchMemberApi('/api/v1/toss/quotes?symbols=005930')).status, 403)
    assert.equal(calls.length, 1)
  })
})

test('a data rate limit holds back reads but not consent, and a consent limit holds back nothing else', async () => {
  const original = globalThis.fetch
  const calls = []
  const limited = new Set(['/api/v1/watchlist'])
  globalThis.fetch = async url => {
    const path = String(url)
    calls.push(path)
    return new Response('{}', limited.has(path) ? { status: 429, headers: { 'Retry-After': '30' } } : { status: 200 })
  }
  try {
    transport.clearRateLimitCooldown()
    transport.setMemberSession('a.b.c', 'user-limit')
    await transport.fetchMemberApi('/api/v1/watchlist')
    assert.equal((await transport.fetchMemberApi('/api/v1/market/snapshot')).status, 429)
    assert.equal((await transport.fetchMemberApi('/api/v1/consent/analytics')).status, 200)
    assert.deepEqual(calls, ['/api/v1/watchlist', '/api/v1/consent/analytics'])
    transport.clearRateLimitCooldown()
    limited.add('/api/v1/consent/analytics')
    assert.equal((await transport.fetchMemberApi('/api/v1/consent/analytics')).status, 429)
    assert.equal((await transport.fetchMemberApi('/api/v1/market/snapshot')).status, 200)
  } finally {
    globalThis.fetch = original
    transport.clearRateLimitCooldown()
  }
})
