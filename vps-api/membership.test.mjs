import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMembership } from './membership-provider.mjs'
import { buildApp } from './server.mjs'

const admin = '00000000-0000-4000-8000-000000000001'
const applicant = '00000000-0000-4000-8000-000000000002'
const other = '00000000-0000-4000-8000-000000000003'
const secretKey = 'sb_secret_fixture-server'
const users = { administrator: admin, applicant, notgoogle: applicant, other }
const auth = (token, claims = {}) => ({
  authorization: 'Bearer ' + token + '.' + Buffer.from(JSON.stringify({
    sub: users[token] ?? applicant, iss: 'https://example.supabase.co/auth/v1',
    aud: 'authenticated', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 300, ...claims,
  })).toString('base64url') + '.signature',
})
const member = (id, status) => ({ user_id: id, email: id + '@example.test', status })
const financeRoutes = [
  '/api/v1/fx/latest',
  '/api/v1/fx/history?base=USD&quote=KRW',
  '/api/v1/economy/korea',
  '/api/v1/economy/indicators',
  '/api/v1/disclosures/kr?q=005930',
  '/api/v1/market/snapshot',
  '/api/v1/market/history?symbolId=kospi',
]

async function setup(t, options = {}) {
  const rows = new Map([[admin, member(admin, 'approved')], [other, member(other, 'approved')]])
  const favorites = new Map()
  let watchlistAvailable = true
  const consents = new Map()
  let consentAvailable = true
  const calls = []
  let available = true
  const membership = createMembership({
    url: 'https://example.supabase.co', publicKey: 'sb_publishable_fixture-public', secretKey, adminId: admin,
    fetchImpl: async (url, request) => {
      assert.equal(url.origin, 'https://example.supabase.co')
      if (!available) return Response.json({}, { status: 503 })
      if (url.pathname === '/auth/v1/user') {
        const token = request.headers.Authorization.split(' ')[1].split('.')[0]
        const id = users[token]
        assert.equal(request.headers.apikey, 'sb_publishable_fixture-public')
        if (!id) return Response.json({}, { status: 401 })
        return Response.json({ id, email: id + '@example.test', email_confirmed_at: '2026-01-01',
          app_metadata: { provider: token === 'notgoogle' ? 'email' : 'google' },
          user_metadata: { role: 'administrator', status: 'approved' },
        })
      }
      if (url.pathname === '/rest/v1/rpc/finance_stage_fundamentals') {
        assert.equal(request.headers.apikey, secretKey)
        assert.equal(request.headers.Authorization, undefined)
        assert.equal(request.method, 'POST')
        const { payload } = JSON.parse(request.body)
        calls.push('storage')
        return Response.json({ status: 'staged', snapshotId: payload.snapshot.snapshot_id })
      }
      if (url.pathname === '/rest/v1/rpc/finance_read_watchlist') {
        assert.equal(request.headers.apikey, secretKey)
        assert.equal(request.method, 'POST')
        const { member_id } = JSON.parse(request.body)
        return Response.json([...favorites.values()].filter(row => row.user_id === member_id)
          .map(({ market, exchange, symbol }) => ({ market, exchange, symbol })))
      }
      if (url.pathname.startsWith('/rest/v1/rpc/finance_') && url.pathname.endsWith('_analytics_consent')) {
        assert.equal(request.headers.apikey, secretKey)
        assert.equal(request.method, 'POST')
        if (!consentAvailable) return Response.json({ code: 'PGRST202' }, { status: 404 })
        const body = JSON.parse(request.body)
        if (url.pathname.includes('_write_')) {
          const revision = consents.get(body.member_id)?.revision ?? 0
          if (body.granted && body.expected !== revision) return Response.json(null)
          consents.set(body.member_id, { granted: body.granted, policyVersion: body.version, revision: revision + 1 })
        }
        return Response.json(consents.get(body.member_id) ?? null)
      }
      if (url.pathname === '/rest/v1/finance_member_watchlist') {
        assert.equal(request.headers.apikey, secretKey)
        if (!watchlistAvailable) return Response.json({}, { status: 503 })
        if (request.method === 'POST') {
          assert.equal(request.headers.Prefer, 'resolution=ignore-duplicates,return=minimal')
          assert.equal(url.searchParams.get('on_conflict'), 'user_id,market,symbol')
          for (const row of JSON.parse(request.body)) {
            const key = JSON.stringify([row.user_id, row.market, row.symbol])
            if (!favorites.has(key)) favorites.set(key, row)
          }
          return new Response(null, { status: 201 })
        }
        assert.equal(request.method, 'DELETE')
        for (const [key, row] of favorites) {
          if (['user_id', 'market', 'exchange', 'symbol'].every(field => 'eq.' + row[field] === url.searchParams.get(field))) {
            favorites.delete(key)
          }
        }
        return new Response(null, { status: 204 })
      }
      assert.equal(url.pathname, '/rest/v1/finance_members')
      assert.equal(request.headers.apikey, secretKey)
      assert.equal(request.headers.Authorization, undefined)
      const id = url.searchParams.get('user_id')?.slice(3)
      if (request.method === 'POST') {
        const body = JSON.parse(request.body)
        assert.deepEqual(Object.keys(body).sort(), ['email', 'user_id'])
        if (!rows.has(body.user_id)) rows.set(body.user_id, member(body.user_id, 'pending'))
        return new Response(null, { status: 201 })
      }
      if (request.method === 'PATCH') {
        const row = rows.get(id)
        if (!row || url.searchParams.get('status') !== 'eq.' + row.status) return Response.json([])
        const updated = { ...row, ...JSON.parse(request.body) }
        rows.set(id, updated)
        return Response.json([updated])
      }
      return Response.json([...rows.values()].filter(row =>
        (!id || row.user_id === id) &&
        (!url.searchParams.has('status') || 'eq.' + row.status === url.searchParams.get('status')) &&
        (!url.searchParams.has('email') || 'eq.' + row.email === url.searchParams.get('email'))))
    },
  })
  const track = name => () => { calls.push(name); return { source: name } }
  const app = await buildApp({
    logger: false, membership, fx: { latest: track('FX'), history: track('FX') },
    ecos: track('ECOS'), dart: track('DART'), memberFred: track('FRED'), ...options,
  })
  t.after(() => app.close())
  return { app, calls, rows, consents, consentOffline: () => { consentAvailable = false }, watchlistOffline: () => { watchlistAvailable = false }, offline: () => { available = false } }
}

test('each legacy finance route requires a verified Google token and an approved account before serving data', async t => {
  const { app, calls } = await setup(t)
  for (const url of financeRoutes) {
    assert.equal((await app.inject({ url })).statusCode, 401)
    assert.equal((await app.inject({ url, headers: auth('invalid') })).statusCode, 401)
    assert.equal((await app.inject({ url, headers: auth('notgoogle') })).statusCode, 401)
    assert.equal((await app.inject({ url, headers: auth('applicant') })).statusCode, 403)
  }
  assert.equal((await app.inject({ url: financeRoutes[0], method: 'HEAD' })).statusCode, 401)
  assert.deepEqual(calls, [])
  assert.equal((await app.inject('/health')).statusCode, 200)
  const preflight = await app.inject({ url: '/api/v1/admin/members', method: 'OPTIONS' })
  assert.equal(preflight.statusCode, 204)
  assert.match(preflight.headers['access-control-allow-headers'], /Authorization/)
  for (const url of financeRoutes) {
    const response = await app.inject({ url, headers: auth('other') })
    assert.equal(response.statusCode, 200, url)
    assert.equal(response.headers['cache-control'], 'no-store')
  }
  assert.deepEqual(calls, ['FX', 'FX', 'ECOS', 'FRED', 'DART'])
})

test('registration stays pending on repeats and administrator transitions immediately govern existing tokens', async t => {
  const { app, calls } = await setup(t)
  const pathname = '/api/v1/admin/members'
  const session = () => app.inject({ url: '/api/v1/session', headers: auth('applicant') })
  const update = (actor, status, expectedStatus, id = applicant) => app.inject({
    url: pathname + '/' + id, method: 'PATCH', headers: auth(actor), payload: { status, expectedStatus },
  })
  for (const response of await Promise.all([session(), session()])) {
    assert.equal(response.json().status, 'pending')
    assert.equal(response.json().admin, false)
  }
  assert.equal((await update('applicant', 'approved', 'pending')).statusCode, 403)
  assert.equal((await app.inject({ url: pathname, headers: auth('applicant') })).statusCode, 403)
  assert.equal((await update('other', 'approved', 'pending')).json().code, 'ADMIN_REQUIRED')
  assert.equal((await app.inject({ url: pathname, headers: auth('other') })).statusCode, 403)
  const adminList = await app.inject({ url: pathname, headers: auth('administrator') })
  assert.equal(adminList.statusCode, 200)
  assert.equal(adminList.json().members.length, 3)
  assert.equal((await app.inject({ url: financeRoutes[0], headers: auth('administrator') })).statusCode, 200)
  assert.equal((await update('administrator', 'suspended', 'approved', admin)).statusCode, 409)
  assert.equal((await update('administrator', 'approved', 'pending')).json().reviewed_by, admin)
  const duplicate = await update('administrator', 'approved', 'pending')
  assert.equal(duplicate.statusCode, 409)
  assert.equal(duplicate.json().code, 'MEMBER_STATUS_CONFLICT')
  assert.equal((await update('administrator', 'rejected', 'pending')).statusCode, 409)
  assert.equal((await session()).json().status, 'approved')
  assert.equal((await app.inject({ url: financeRoutes[0], headers: auth('applicant') })).statusCode, 200)
  for (const [next, prior] of [['suspended', 'approved'], ['rejected', 'suspended']]) {
    assert.equal((await update('administrator', next, prior)).statusCode, 200)
    assert.equal((await session()).json().status, next)
    assert.equal((await app.inject({ url: financeRoutes[0], headers: auth('applicant') })).statusCode, 403)
    assert.equal((await app.inject({ url: pathname, headers: auth('applicant') })).statusCode, 403)
  }
  assert.deepEqual(calls, ['FX', 'FX'])
})

test('the account quota is independent of client IP and auth failure is closed', async t => {
  const { app, calls, offline } = await setup(t, { memberRateLimit: 1 })
  const request = (token, ip) => app.inject({ url: financeRoutes[0], headers: auth(token), remoteAddress: ip })
  assert.equal((await request('other', '192.0.2.1')).statusCode, 200)
  const limited = await request('other', '192.0.2.2')
  assert.equal(limited.statusCode, 429)
  assert.equal(limited.json().code, 'MEMBER_RATE_LIMITED')
  assert.ok(Number(limited.headers['retry-after']) > 0)
  assert.equal((await request('administrator', '192.0.2.2')).statusCode, 200)
  offline()
  const unavailable = await request('other', '192.0.2.3')
  assert.equal(unavailable.statusCode, 503)
  assert.equal(unavailable.json().code, 'MEMBERSHIP_UNAVAILABLE')
  assert.deepEqual(calls, ['FX', 'FX'])
})

test('wrong issuer, audience, role, subject or expired tokens cannot reach finance data', async t => {
  const { app, calls } = await setup(t)
  for (const claims of [
    { iss: 'https://other.example/auth/v1' }, { aud: ['anon'] }, { role: 'anon' },
    { exp: 1 }, { sub: applicant }, { sub: '' },
  ]) {
    assert.equal((await app.inject({ url: financeRoutes[0], headers: auth('other', claims) })).statusCode, 401)
  }
  assert.deepEqual(calls, [])
})

test('administrators can filter and search and revoke approval back to pending', async t => {
  const { app } = await setup(t)
  const url = '/api/v1/admin/members'
  const adminHeaders = auth('administrator')
  assert.deepEqual((await app.inject({ url: url + '?status=pending', headers: adminHeaders })).json().members, [])
  const search = actor => app.inject({ url: url + '/search', method: 'POST', headers: auth(actor),
    payload: { email: member(other, 'approved').email, status: 'approved' } })
  assert.equal((await search('other')).statusCode, 403)
  assert.deepEqual((await search('administrator')).json().members.map(row => row.user_id), [other])
  const revoke = await app.inject({ url: url + '/' + other, method: 'PATCH', headers: adminHeaders,
    payload: { status: 'pending', expectedStatus: 'approved' } })
  assert.equal(revoke.json().status, 'pending')
  assert.equal((await app.inject({ url: financeRoutes[0], headers: auth('other') })).statusCode, 403)
  assert.deepEqual((await app.inject({ url: url + '?status=pending', headers: adminHeaders })).json().members.map(row => row.user_id), [other])
})

// The legacy free-text search path stays rejected. /api/v1/disclosures/us now exists only as the
// symbol-based SEC filings route (covered in new-routes.test.mjs), so the old query shape returns no data.
test('the legacy US disclosures search query returns no data', async t => {
  const { app } = await setup(t)
  const url = '/api/v1/disclosures/us?q=AAPL'
  assert.equal((await app.inject({ url })).statusCode, 401)
  const legacy = await app.inject({ url, headers: auth('other') })
  assert.equal(legacy.statusCode, 400)
  assert.equal(legacy.json().filings, undefined)
})


test('an administrator can restore a suspended member and a fresh session can use finance data', async t => {
  const { app, rows } = await setup(t)
  rows.set(other, member(other, 'suspended'))
  const blocked = await app.inject({ url: financeRoutes[0], headers: auth('other') })
  assert.equal(blocked.statusCode, 403)
  const restored = await app.inject({
    method: 'PATCH', url: '/api/v1/admin/members/' + other, headers: auth('administrator'),
    payload: { status: 'approved', expectedStatus: 'suspended' },
  })
  assert.equal(restored.json().status, 'approved')
  assert.equal(restored.json().reviewed_by, admin)
  const fresh = auth('other', { exp: Math.floor(Date.now() / 1000) + 600 })
  const session = await app.inject({ url: '/api/v1/session', headers: fresh })
  assert.equal(session.json().status, 'approved')
  assert.equal(session.json().admin, false)
  assert.equal((await app.inject({ url: financeRoutes[0], headers: fresh })).statusCode, 200)
  assert.equal((await app.inject(financeRoutes[0])).statusCode, 401)
})

test('watchlist scopes writes and reads to approved account including admin and rejects invalid identifiers', async t => {
  const { app } = await setup(t)
  const path = '/api/v1/watchlist'
  const apple = { market: 'US', exchange: 'XNAS', symbol: 'AAPL' }
  const samsung = { market: 'KR', exchange: 'XKRX', symbol: '005930' }
  const list = (actor, url = path) => app.inject({ url, headers: auth(actor) })
  const add = (actor, items) => app.inject({ url: path, method: 'POST', headers: auth(actor), payload: { items } })
  const deleteApple = (actor, exchange = apple.exchange) => app.inject({
    url: path + '/US/' + exchange + '/AAPL', method: 'DELETE', headers: auth(actor),
  })

  assert.equal((await app.inject(path)).statusCode, 401)
  assert.equal((await add('applicant', [apple])).statusCode, 403)
  assert.equal((await add('other', [{ ...apple, user_id: admin }])).statusCode, 400)
  assert.equal((await add('other', [{ ...apple, exchange: 'XKRX' }])).statusCode, 400)
  assert.equal((await add('other', [{ ...samsung, symbol: '00593' }])).statusCode, 400)
  assert.equal((await list('administrator', path + '?user_id=' + other)).statusCode, 400)
  assert.equal((await deleteApple('other', 'XKRX')).statusCode, 400)
  assert.match((await app.inject({ url: path, method: 'OPTIONS' })).headers['access-control-allow-methods'], /\bDELETE\b/)

  const alias = { ...apple, exchange: 'US' }
  const writes = await Promise.all([add('other', [apple, alias]), add('other', [samsung]), add('administrator', [alias])])
  assert.deepEqual(writes.map(response => response.statusCode), [204, 204, 204])
  assert.equal((await add('other', [alias])).statusCode, 204)
  assert.deepEqual((await list('other')).json().items.sort((a, b) => a.symbol.localeCompare(b.symbol)), [samsung, apple])
  assert.deepEqual((await list('administrator')).json().items, [alias])

  assert.equal((await deleteApple('administrator')).statusCode, 204)
  assert.deepEqual((await list('administrator')).json().items, [alias])
  const genians = { market: 'KR', exchange: 'XKRX', symbol: '263860' }
  const changes = await Promise.all([deleteApple('other'), deleteApple('other'), add('other', [genians])])
  assert.deepEqual(changes.map(response => response.statusCode), [204, 204, 204])
  assert.deepEqual((await list('other')).json().items, [samsung, genians])
  assert.deepEqual((await list('administrator')).json().items, [alias])
})

test('failed watchlist write preserves the last persisted list', async t => {
  const { app, watchlistOffline } = await setup(t)
  const headers = auth('other')
  const url = '/api/v1/watchlist'
  const apple = { market: 'US', exchange: 'XNAS', symbol: 'AAPL' }
  assert.equal((await app.inject({ url, method: 'POST', headers, payload: { items: [apple] } })).statusCode, 204)
  watchlistOffline()
  const failed = await app.inject({ url: url + '/US/XNAS/AAPL', method: 'DELETE', headers })
  assert.equal(failed.statusCode, 503)
  assert.deepEqual((await app.inject({ url, headers })).json(), { items: [apple] })
})

test('storage sync is opt-in, cache-only, and restricted to approved administrators', async t => {
  const symbol = '005930'
  const issue = { symbol, market: 'KOSPI', isin: 'KR7005930003', shareClass: '보통주', asOf: '2026-01-01' }
  let reads = 0
  const dart = Object.assign(() => assert.fail('external DART collection is not permitted during storage sync'), {
    readCachedFinancials: async () => {
      reads++
      return { mapping: { status: 'exact-code', issue, issueAsOf: issue.asOf,
        issuer: { corpCode: '99900001', name: 'isolated fixture' } }, years: [{
          status: 'available', scope: 'OFS', period: 'annual', reportCode: '11011', year: '2025',
          issuerCorpCode: '99900001', sourceVersion: 1, collectedAt: '2026-04-01T00:00:00Z',
          fiscalEnd: '2025-12-31', receipt: { id: '20260401000001', filedAt: '2026-04-01' },
          accounts: [{ id: 'revenue', current: { status: 'reported', value: '9007199254740993' } }],
        }] }
    },
  })
  const memberKrx = { cachedIssue: async () => issue, cachedMarketObservation: async () => null }
  const options = { dart, memberKrx }
  const { app: disabled } = await setup(t, options)
  const request = { method: 'POST', url: '/api/v1/financials/kr/005930/storage-sync' }
  assert.equal((await disabled.inject({ ...request, headers: auth('administrator') })).statusCode, 404)
  const { app, rows, calls } = await setup(t, { ...options, financialStorageEnabled: true })
  assert.equal((await app.inject(request)).statusCode, 401)
  for (const status of ['pending', 'rejected', 'suspended', 'approved']) {
    rows.set(applicant, member(applicant, status))
    assert.equal((await app.inject({ ...request, headers: auth('applicant') })).statusCode, 403)
  }
  assert.equal(reads, 0)
  const response = await app.inject({ ...request, headers: auth('administrator') })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(Object.keys(response.json()).sort(), ['snapshotId', 'status'])
  assert.equal(reads, 1)
  assert.deepEqual(calls, ['storage'])
})

test('concurrent identical token and member checks share one upstream call; nothing is kept afterwards; a status change is never answered from an older lookup', async () => {
  const upstream = { user: 0, member: 0 }
  let release
  const gate = new Promise(resolve => { release = resolve })
  const id = admin
  const membership = createMembership({
    url: 'https://example.supabase.co', publicKey: 'sb_publishable_fixture-public', secretKey, adminId: admin,
    fetchImpl: async url => {
      if (url.pathname === '/auth/v1/user') {
        upstream.user++
        await gate
        return Response.json({ id, email: 'a@example.test', email_confirmed_at: '2026-01-01T00:00:00Z', app_metadata: { provider: 'google' } })
      }
      upstream.member++
      await gate
      return Response.json([{ user_id: id, email: 'a@example.test', status: 'approved', created_at: '2026-01-01T00:00:00Z' }])
    },
  })
  const claims = Buffer.from(JSON.stringify({ iss: 'https://example.supabase.co/auth/v1', aud: 'authenticated', role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 600, sub: id })).toString('base64url')
  const token = `h.${claims}.s`
  const first = Promise.all([membership.verify(token), membership.verify(token), membership.read(id), membership.read(id)])
  release()
  const [a, b, c, d] = await first
  assert.deepEqual([upstream.user, upstream.member], [1, 1])
  assert.equal(a, b)
  assert.equal(c, d)
  await membership.verify(token)
  await membership.read(id)
  assert.deepEqual([upstream.user, upstream.member], [2, 2], 'a finished check is not reused')
})

test('the API starts the member lookup with the token check but only trusts it for the verified user, and a forged or failed lookup changes no decision', async t => {
  const order = []
  const verified = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const stranger = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const statuses = { [verified]: 'approved', [stranger]: 'suspended' }
  let failFirstRead = false
  let reads = 0
  const membership = {
    // Token "ok" claims the user it really is; token "forged" claims a suspended stranger but verifies as the approved user.
    claimedSubject: token => token.startsWith('ok.') ? verified : token.startsWith('forged.') ? stranger : null,
    verify: async token => {
      order.push('verify')
      await new Promise(resolve => setTimeout(resolve, 20))
      return token.startsWith('ok.') || token.startsWith('forged.') ? { id: verified } : null
    },
    read: async id => {
      order.push('read:' + id)
      if (failFirstRead && ++reads === 1) throw new Error('lookup failed')
      return { status: statuses[id] }
    },
    isAdmin: () => false,
  }
  const app = await buildApp({ logger: false, membership })
  t.after(() => app.close())
  const call = name => app.inject({ url: '/api/v1/watchlist', headers: { authorization: `Bearer ${name}.x.y` } })
  const lookups = () => order.filter(entry => entry.startsWith('read:')).length

  const first = await call('ok')
  assert.notEqual(first.statusCode, 403)
  assert.match(first.headers['server-timing'], /^token;dur=\d+\.\d, member;dur=\d+\.\d, total;dur=\d+\.\d$/, 'durations only, no identifiers')
  assert.deepEqual(order.slice(0, 2).sort(), ['read:' + verified, 'verify'].sort(), 'both started before either finished')
  assert.equal(lookups(), 1, 'the early lookup is reused')

  order.length = 0
  assert.notEqual((await call('forged')).statusCode, 403, 'the decision is for the verified user, never for the claimed id')
  assert.equal(lookups(), 2, 'the mismatching early lookup is discarded and repeated for the verified id')
  assert.ok(order.includes('read:' + stranger) && order.filter(entry => entry === 'read:' + verified).length === 1)

  assert.equal((await call('nope')).statusCode, 401)

  order.length = 0
  failFirstRead = true
  assert.notEqual((await call('ok')).statusCode, 403)
  assert.equal(lookups(), 2, 'a failed early lookup is repeated')
})

test('the lookup started with the token check is capped, so forged tokens cannot multiply the upstream load', async t => {
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  let verified = 0
  let early = 0
  let running = 0
  let peak = 0
  const membership = {
    claimedSubject: () => id,
    verify: async () => { await new Promise(resolve => setTimeout(resolve, 60)); verified++; return { id } },
    read: async () => {
      if (!verified) early++
      running++; peak = Math.max(peak, running)
      await new Promise(resolve => setTimeout(resolve, 5))
      running--
      return { status: 'approved' }
    },
    isAdmin: () => false,
  }
  const app = await buildApp({ logger: false, membership })
  t.after(() => app.close())
  const results = await Promise.all(Array.from({ length: 30 }, () => app.inject({ url: '/api/v1/watchlist', headers: { authorization: 'Bearer ok.x.y' } })))
  assert.ok(results.every(response => response.statusCode !== 403))
  assert.ok(early <= 8, `early lookups ${early}`)
  assert.ok(early >= 1)
})

test('CORS preflights do not use up the per-IP data allowance, and have their own cap', async t => {
  const { app } = await setup(t)
  const ip = '192.0.2.77'
  for (let i = 0; i < 100; i++) assert.equal((await app.inject({ url: '/api/v1/fx/latest', method: 'OPTIONS', remoteAddress: ip })).statusCode, 204)
  for (let i = 0; i < 60; i++) assert.equal((await app.inject({ url: '/api/v1/fx/latest', headers: auth('administrator'), remoteAddress: ip })).statusCode, 200, 'data request ' + i)
  const data = await app.inject({ url: '/api/v1/fx/latest', headers: auth('administrator'), remoteAddress: ip })
  assert.equal(data.statusCode, 429, 'the data limit of 60 per minute still applies')
  assert.ok(Number(data.headers['retry-after']) > 0)
  let refused = 0
  for (let i = 0; i < 40; i++) if ((await app.inject({ url: '/api/v1/fx/latest', method: 'OPTIONS', remoteAddress: ip })).statusCode === 429) refused++
  assert.ok(refused > 0, 'preflights are capped too (120 per minute)')
})

test('usage-statistics consent is read and written only for the verified requester', async t => {
  const { app, consents, consentOffline } = await setup(t)
  const url = '/api/v1/consent/analytics'
  const read = token => app.inject({ url, headers: auth(token) })
  const save = (token, payload) => app.inject({ url, method: 'POST', headers: auth(token), payload })
  assert.equal((await app.inject({ url })).statusCode, 401)
  assert.equal((await read('applicant')).statusCode, 403)
  assert.equal((await save('applicant', { granted: true, policyVersion: '2026-12-15', revision: 0 })).statusCode, 403)
  assert.deepEqual((await read('other')).json(), { granted: null, revision: 0 })
  assert.equal((await save('other', { granted: true, policyVersion: '2026-12-15', revision: 0 })).json().granted, true)
  assert.deepEqual([...consents.keys()], [other])
  assert.deepEqual((await read('administrator')).json(), { granted: null, revision: 0 })
  assert.equal((await save('other', { granted: false, policyVersion: '2026-12-15', revision: 0 })).json().granted, false)
  // An agreement sent before that withdrawal cannot undo it.
  const late = await save('other', { granted: true, policyVersion: '2026-12-15', revision: 1 })
  assert.equal(late.statusCode, 409)
  assert.equal(late.json().code, 'CONSENT_CONFLICT')
  assert.equal((await read('other')).json().granted, false)
  // Nobody can name another account, and nothing but the two fields is accepted.
  const valid = { granted: true, policyVersion: '2026-12-15', revision: 2 }
  for (const payload of [{ ...valid, userId: admin }, { granted: true }, { granted: true, policyVersion: '2026-12-15' }, { ...valid, policyVersion: 'v1' },
    ...[1, 0, 'true', 'false', null, [true]].map(granted => ({ ...valid, granted }))]) {
    assert.equal((await save('other', payload)).statusCode, 400)
  }
  assert.equal((await app.inject({ url: url + '?userId=' + admin, headers: auth('other') })).statusCode, 400)
  assert.equal(consents.has(admin), false)
  // The migration not applied yet: unavailable, not "unanswered".
  consentOffline()
  for (const response of [await read('other'), await save('other', { granted: true, policyVersion: '2026-12-15', revision: 2 })]) {
    assert.equal(response.statusCode, 503)
    assert.equal(response.json().code, 'CONSENT_UNAVAILABLE')
  }
})

test('consent keeps its own allowance: a member at the data limit can still withdraw, and consent is limited too', async t => {
  const { app } = await setup(t, { memberRateLimit: 3, consentRateLimit: 2 })
  const url = '/api/v1/consent/analytics'
  const data = () => app.inject({ url: '/api/v1/watchlist', headers: auth('other') })
  for (let i = 0; i < 3; i++) assert.equal((await data()).statusCode, 200)
  assert.equal((await data()).statusCode, 429)
  const save = () => app.inject({ url, method: 'POST', headers: auth('other'), payload: { granted: false, policyVersion: '2026-12-15', revision: 0 } })
  assert.equal((await save()).statusCode, 200)
  assert.equal((await app.inject({ url, headers: auth('other') })).statusCode, 200)
  const refused = await save()
  assert.equal(refused.statusCode, 429)
  assert.ok(Number(refused.headers['retry-after']) > 0)
  assert.equal((await data()).statusCode, 429)
})
