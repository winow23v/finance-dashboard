import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { CBOE_VIX_URL, configureCboeVix, createCboeVix, parseVixHistory } from './cboe-vix-provider.mjs'
import { buildApp } from './server.mjs'

// Tail of the published file as read on 2026-12-11.
const csv = 'DATE,OPEN,HIGH,LOW,CLOSE\r\n01/02/1990,17.240000,17.240000,17.240000,17.240000\r\n' +
  '12/08/2026,22.390000,23.660000,21.400000,21.830000\r\n12/09/2026,22.710000,23.330000,20.470000,20.730000\r\n' +
  '12/10/2026,21.700000,26.530000,19.890000,26.230000\r\n'
// 2026-12-11 10:00 ET
const morning = Date.parse('2026-12-11T15:00:00Z')

test('the latest confirmed close and the change against the previous row', () => {
  assert.deepEqual(parseVixHistory(csv, '2026-12-11'),
    { value: 26.23, tradingDate: '2026-12-10', previousClose: 20.73, previousDate: '2026-12-09', change: 5.5, changePercent: 26.53 })
  // A row dated after the current ET day is skipped, not shown.
  assert.equal(parseVixHistory(csv, '2026-12-09').tradingDate, '2026-12-09')
  for (const bad of ['', 'DATE,CLOSE\n12/10/2026,1', csv.replace('26.230000', ''), csv.replace('26.230000', '-1'), csv.replace('26.230000', 'abc'),
    csv.replace('12/10/2026', '2026-12-10'), csv.replace('12/10/2026', '02/30/2026'), csv.replace('12/10/2026', '12/09/2026'),
    csv.replace('26.230000', '26.23,9')]) {
    assert.throws(() => parseVixHistory(bad, '2026-12-11'), { code: 'CBOE_VIX_INVALID' })
  }
})

test('memory cache: one download for concurrent and repeated reads within the TTL, one attempt after a failure', async () => {
  let time = morning
  let calls = 0
  let fail = false
  let release
  const gate = new Promise(resolve => { release = resolve })
  const vix = createCboeVix({ clock: () => time, fetchImpl: async (url, init) => {
    calls++
    assert.equal(url, CBOE_VIX_URL)
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal instanceof AbortSignal)
    await gate
    return fail ? new Response('busy', { status: 503 }) : new Response(csv)
  } })
  const pending = [vix(), vix(), vix()]
  release()
  const [first] = await Promise.all(pending)
  assert.equal(calls, 1)
  assert.equal(first.value, 26.23)
  assert.equal(first.source, 'Cboe')
  assert.equal(first.cacheMinutes, 30)
  time += 29 * 60_000
  await vix()
  assert.equal(calls, 1)
  time += 2 * 60_000
  fail = true
  await assert.rejects(vix(), { code: 'CBOE_VIX_UNAVAILABLE' })
  await assert.rejects(vix(), error => error.code === 'CBOE_VIX_UNAVAILABLE' && error.retryAfter > 0)
  assert.equal(calls, 2)
  time += 5 * 60_000 + 1
  fail = false
  assert.equal((await vix()).value, 26.23)
  assert.equal(calls, 3)
})

test('a hung download is aborted at the deadline', async () => {
  const vix = createCboeVix({ timeoutMs: 20, fetchImpl: (_url, { signal }) => new Promise((_, reject) =>
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))) })
  await assert.rejects(vix(), { code: 'CBOE_VIX_TIMEOUT' })
})

test('off unless CBOE_VIX_DAILY=1; the module never writes files', async () => {
  assert.equal(configureCboeVix({}), undefined)
  assert.equal(configureCboeVix({ CBOE_VIX_DAILY: 'true' }), undefined)
  assert.equal(typeof configureCboeVix({ CBOE_VIX_DAILY: '1' }), 'function')
  const source = await readFile(new URL('./cboe-vix-provider.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /node:fs|writeFile|sqlite|supabase/i)
})

test('VIX route: admin only, checked before any Cboe call; no shared cache; enabled: false when off', async t => {
  let calls = 0
  const cboeVix = async () => { calls++; return { value: 26.23, tradingDate: '2026-12-10', source: 'Cboe' } }
  const membership = { verify: token => ({ 'a.a.a': { id: 'admin' }, 'm.m.m': { id: 'member' }, 'p.p.p': { id: 'pending' } })[token] ?? null,
    read: id => ({ status: id === 'pending' ? 'pending' : 'approved' }), isAdmin: id => id === 'admin' }
  const app = await buildApp({ logger: false, membership, cboeVix })
  t.after(() => app.close())
  const get = (token, url = '/api/v1/market/us/vix') => app.inject({ url, headers: token ? { authorization: `Bearer ${token}` } : {} })
  assert.equal((await get()).statusCode, 401)
  assert.equal((await get('x.y.z')).statusCode, 401)
  assert.equal((await get('p.p.p')).statusCode, 403)
  const member = await get('m.m.m')
  assert.equal(member.statusCode, 403)
  assert.equal(member.json().code, 'ADMIN_REQUIRED')
  assert.doesNotMatch(member.body, /26\.23|Cboe/)
  // A client-supplied admin flag changes nothing.
  assert.equal((await app.inject({ url: '/api/v1/market/us/vix?admin=1', headers: { authorization: 'Bearer m.m.m' } })).statusCode, 403)
  assert.equal(calls, 0)
  const admin = await get('a.a.a')
  assert.equal(admin.statusCode, 200)
  assert.equal(admin.json().value, 26.23)
  assert.equal(admin.json().enabled, true)
  assert.equal(admin.headers['cache-control'], 'no-store')
  assert.equal(admin.headers['x-cache-stored-at'], undefined)
  assert.equal(calls, 1)

  const disabled = await buildApp({ logger: false, membership })
  t.after(() => disabled.close())
  const off = await disabled.inject({ url: '/api/v1/market/us/vix', headers: { authorization: 'Bearer a.a.a' } })
  assert.equal(off.statusCode, 200)
  assert.deepEqual(off.json(), { enabled: false })
  assert.equal((await disabled.inject({ url: '/api/v1/market/us/vix', headers: { authorization: 'Bearer m.m.m' } })).statusCode, 403)
})
