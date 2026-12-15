import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUsMarketProvider } from './us-market-provider.mjs'
import { createProviderHealth, usCollectionHours } from './health-provider.mjs'
import { createKrxProvider, krxCollectionEndpoints } from './krx-provider.mjs'
import { ProviderError, withHealthMetadata } from './public-provider.mjs'
import { buildApp } from './server.mjs'

test('provider monitoring suppresses scheduled waiting, redacts errors and deduplicates alert/recovery events', async () => {
  let now = Date.parse('2026-11-26')
  const health = createProviderHealth({ clock: () => now, alertDelayMs: 1_000 })
  await health.observe('yfinance', () => ({ status: 'unavailable', reason: 'collecting' }))
  assert.equal(health.snapshot().providers.find(row => row.provider === 'yfinance').status, 'Not Yet Collected')
  await health.observe('yfinance', () => ({ status: 'stale', reason: 'not-published' }))
  assert.equal(health.snapshot().providers.find(row => row.provider === 'yfinance').status, 'Stale')
  const fail = () => health.observe('fx', () => { throw new ProviderError(504, 'PROVIDER_TIMEOUT') })
  await assert.rejects(fail())
  now += 2_000
  await assert.rejects(fail())
  await assert.rejects(fail())
  assert.deepEqual(health.snapshot().alerts.events.map(event => event.kind), ['incident'])
  await health.observe('fx', () => ({ reference: { observationDate: '2026-11-25', collectedAt: new Date(now).toISOString() } }))
  assert.deepEqual(health.snapshot().alerts.events.map(event => event.kind), ['incident', 'recovery'])
  assert.equal(health.snapshot().providers.find(row => row.provider === 'fx').observationDate, '2026-11-25')
  await assert.rejects(health.observe('fx', () => { throw new Error('private path and token') }))
  assert.ok(!JSON.stringify(health.snapshot()).includes('private'))
})

test('operational health endpoint requires approved administrator', async t => {
  const app = await buildApp({ logger: false, membership: {
    verify: token => ({ id: token }),
    read: id => ({ status: ['pending', 'rejected', 'suspended'].includes(id.split('.')[1]) ? id.split('.')[1] : 'approved' }),
    isAdmin: id => id !== 'test.user.token',
  } })
  t.after(() => app.close())
  const url = '/api/v1/admin/providers'
  assert.equal((await app.inject(url)).statusCode, 401)
  assert.equal((await app.inject({ url, headers: { authorization: 'Bearer test.user.token' } })).statusCode, 403)
  for (const status of ['pending', 'rejected', 'suspended']) {
    const denied = await app.inject({ url, headers: { authorization: `Bearer test.${status}.token` } })
    assert.equal(denied.statusCode, 403)
    assert.deepEqual(denied.json(), { code: 'MEMBER_NOT_APPROVED' })
  }
  const publicHealth = await app.inject('/health')
  assert.equal(publicHealth.statusCode, 200)
  assert.deepEqual(publicHealth.json(), { status: 'ok' })
  const result = await app.inject({ url, headers: { authorization: 'Bearer test.admin.token' } })
  assert.equal(result.statusCode, 200)
  assert.equal(result.json().alerts.mode, 'test')
})

test('ECOS partial failure is distinct from a missing release and DART records a successful query', async () => {
  const date = '2026-11-25'
  const now = '2026-11-26T00:00:00.000Z'
  const health = createProviderHealth({ clock: () => Date.parse(now) })
  const rows = () => Object.fromEntries(health.snapshot().providers.map(row => [row.provider, row]))
  const observation = { status: 'published', observationDate: date, collectedAt: now }
  await health.observe('ecos', () => ({ indicators: [observation, { status: 'unavailable' }] }))
  assert.equal(rows().ecos.status, 'Healthy')
  assert.equal(rows().ecos.observationDate, date)
  assert.equal(rows().ecos.succeededAt, now)
  await health.observe('ecos', () => ({ indicators: [observation, { status: 'unavailable', code: 'ECOS_TIMEOUT' }] }))
  assert.equal(rows().ecos.status, 'Degraded')
  assert.equal(rows().ecos.errorCode, 'ECOS_TIMEOUT')
  await health.observe('dart', () => ({ filings: [{ filedAt: date }] }))
  assert.equal(rows().dart.succeededAt, now)
  assert.equal(rows().dart.observationDate, date)
})

test('DART body and partial rate-limit codes both classify as rate limited', async () => {
  const health = createProviderHealth()
  const status = () => health.snapshot().providers.find(row => row.provider === 'dart').status
  await assert.rejects(health.observe('dart', () => { throw new ProviderError(503, 'DART_PROVIDER_LIMITED') }))
  assert.equal(status(), 'Rate Limited')
  await health.observe('dart', () => ({ filingsError: 'DART_PROVIDER_LIMITED', financials: [] }))
  assert.equal(status(), 'Rate Limited')
})

test('US index snapshot observes stale provider state on the admin health endpoint', async t => {
  const app = await buildApp({ logger: false, membership: {
    verify: token => ({ id: token }), read: () => ({ status: 'approved' }), isAdmin: () => true,
  }, memberUs: {
    index: async symbol => symbol === '^GSPC'
      ? { status: 'stale', reason: 'not-published', price: 100, tradingDate: '2026-11-25' }
      : { status: 'available', price: 200, tradingDate: '2026-11-26' },
  } })
  t.after(() => app.close())
  const headers = { authorization: 'Bearer test.admin.token' }
  assert.equal((await app.inject({ url: '/api/v1/market/snapshot', headers })).statusCode, 200)
  const health = await app.inject({ url: '/api/v1/admin/providers', headers })
  const us = health.json().providers.find(row => row.provider === 'yfinance')
  assert.equal(us.status, 'Stale')
  assert.equal(us.observationDate, '2026-11-25')
  assert.equal(us.consecutiveFailures, 1)
  // Data-access registry rides along for the admin screen; it is descriptive and lists member-visible mismatches.
  const access = health.json().access
  assert.equal(access.termsCheckedAt, '2026-12-10')
  assert.ok(access.flagged.includes('krx') && access.flagged.includes('fred') && access.flagged.includes('yfinance'))
  assert.ok(!access.flagged.includes('sec') && !access.flagged.includes('toss'))
  assert.ok(access.providers.filter(row => row.status !== 'active').every(row => row.exposure === 'none'))
})

test('FX malformed refresh remains stale even while its diagnostic code is redacted', async () => {
  const health = createProviderHealth()
  await health.observe('fx', () => ({ refreshError: 'INVALID_PROVIDER_RESPONSE',
    reference: { observationDate: '2026-11-25' } }))
  const fx = health.snapshot().providers.find(row => row.provider === 'fx')
  assert.equal(fx.status, 'Stale')
  assert.equal(fx.errorCode, null)
  assert.equal(fx.consecutiveFailures, 1)
})

test('KRX scheduled waiting does not clear an earlier failure or disguise an overdue publication', () => {
  const health = createProviderHealth()
  const attempt = { event: 'krx-collection', endpoint: 'idx/kospi_dd_trd', result: 'empty', latestDate: '2026-11-24' }
  const status = () => health.snapshot().providers.find(row => row.provider === 'krx').status
  health.krx({ ...attempt, pendingPublication: true })
  assert.equal(status(), 'Pending Publication')
  health.krx(attempt)
  assert.equal(status(), 'Stale')
  health.krx({ ...attempt, pendingPublication: true })
  assert.equal(status(), 'Stale')
  health.krx({ ...attempt, result: 'available', latestDate: '2026-11-25' })
  assert.equal(status(), 'Healthy')
})

test('DART company not found does not count as a provider outage', async () => {
  const health = createProviderHealth()
  await health.observe('dart', () => ({ filings: [] }))
  const before = health.snapshot().providers.find(row => row.provider === 'dart')
  await assert.rejects(health.observe('dart', () => { throw new ProviderError(404, 'COMPANY_NOT_FOUND') }))
  assert.deepEqual(health.snapshot().providers.find(row => row.provider === 'dart'), before)
})


test('monitoring keeps idle periods quiet, deduplicates cached failures and bounds test event history', async () => {
  let now = Date.parse('2026-11-26T00:00:00Z')
  const health = createProviderHealth({ clock: () => now, alertDelayMs: 100 })
  const rows = () => Object.fromEntries(health.snapshot().providers.map(row => [row.provider, row]))
  assert.equal(rows().fx.status, 'Not Yet Collected')
  now += 24 * 60 * 60_000
  assert.deepEqual(health.snapshot().alerts, { mode: 'test', events: [] })
  const normal = { reference: { observationDate: '2026-11-25', collectedAt: '2026-11-26T00:00:00Z' } }
  await health.observe('fx', () => withHealthMetadata({ ...normal }, { usedCache: false }))
  assert.equal(rows().fx.usedCache, false)
  const cache = attempted => health.observe('fx', () => withHealthMetadata(
    { ...normal, refreshError: 'PROVIDER_TIMEOUT' }, { usedCache: true, attempted }))
  await cache(true)
  now += 200
  await cache(false)
  assert.equal(rows().fx.consecutiveFailures, 1)
  assert.equal(rows().fx.usedCache, true)
  assert.equal(rows().fx.succeededAt, '2026-11-26T00:00:00.000Z')
  assert.equal(health.snapshot().alerts.events.length, 0)
  for (let i = 0; i < 13; i++) {
    await cache(true)
    now += 200
    await cache(true)
    await cache(true)
    await health.observe('fx', () => normal)
  }
  assert.equal(health.snapshot().alerts.events.length, 20)
  assert.deepEqual(health.snapshot().alerts.events.slice(-2).map(event => event.kind), ['incident', 'recovery'])
  assert.equal(rows().fx.consecutiveFailures, 0)
  for (let i = 0; i < 100; i++) health.krx({ event: 'krx-collection', endpoint: `ignored-${i}`, result: 'error' })
  assert.equal(rows().krx.status, 'Not Yet Collected')
})

test('yfinance counts distinct collector attempts and reports cached snapshot time separately', async () => {
  const health = createProviderHealth()
  const us = () => health.snapshot().providers.find(row => row.provider === 'yfinance')
  const asOf = '2026-11-25T22:00:00Z'
  const attempt = time => health.observe('yfinance', () => withHealthMetadata({
    status: 'stale', reason: 'provider-error', tradingDate: '2026-11-25', collectedAt: asOf,
  }, { usedCache: true, attemptedAt: time, retries: 1 }), '^GSPC')
  await attempt('2026-11-26T01:00:00Z')
  await attempt('2026-11-26T01:00:00Z')
  await attempt('2026-11-26T02:00:00Z')
  assert.equal(us().consecutiveFailures, 2)
  assert.equal(us().succeededAt, '2026-11-25T22:00:00.000Z')
  assert.equal(us().attemptedAt, '2026-11-26T02:00:00.000Z')
  assert.equal(us().retries, 1)
  assert.equal(us().usedCache, true)
})


test('healthy US holdings cannot clear a stale holding or evict its incident under load', async () => {
  let now = Date.parse('2026-11-26T01:00:00Z')
  const health = createProviderHealth({ clock: () => now, alertDelayMs: 100 })
  const us = () => health.snapshot().providers.find(row => row.provider === 'yfinance')
  const read = (symbol, status, reason) => health.observe('yfinance', () => withHealthMetadata({
    status, reason, tradingDate: '2026-11-25', collectedAt: '2026-11-25T22:00:00Z',
  }, { usedCache: true, attemptedAt: new Date(now).toISOString() }), symbol)
  await read('AAPL', 'stale', 'provider-error')
  await read('MSFT', 'available', null)
  assert.equal(us().status, 'Stale')
  assert.equal(us().consecutiveFailures, 1)
  now += 200
  await read('AAPL', 'stale', 'provider-error')
  for (let i = 0; i < 100; i++) await read(`TEST${i}`, 'available', null)
  assert.equal(us().status, 'Stale')
  assert.equal(us().consecutiveFailures, 2)
  assert.deepEqual(health.snapshot().alerts.events.map(event => event.kind), ['incident'])
  await read('AAPL', 'available', null)
  assert.equal(us().status, 'Healthy')
  assert.equal(us().consecutiveFailures, 0)
  assert.deepEqual(health.snapshot().alerts.events.map(event => event.kind), ['incident', 'recovery'])
})


test('repeated unreadable yfinance snapshots count without collector metadata', async t => {
  const root = await mkdtemp(join(tmpdir(), 'provider-health-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'stocks'))
  await writeFile(join(root, 'stocks', 'AAPL.json'), '{bad json')
  let now = Date.parse('2026-11-26T00:00:00Z')
  const health = createProviderHealth({ clock: () => now, alertDelayMs: 100 })
  const us = createUsMarketProvider({ root })
  const read = () => health.observe('yfinance', () => us.stock('AAPL'), 'AAPL')
  await read()
  now += 200
  await read()
  assert.equal(health.snapshot().providers.find(row => row.provider === 'yfinance').consecutiveFailures, 2)
  assert.deepEqual(health.snapshot().alerts.events.map(event => event.kind), ['incident'])
})

test('KRX name-mapping evidence is reported separately and never marks collection Healthy', () => {
  const health = createProviderHealth({ clock: () => Date.parse('2026-12-07T06:00:00Z'), configured: { krx: true } })
  assert.equal(health.snapshot().providers.find(row => row.provider === 'krx').status, 'Not Yet Collected')
  health.krx({ event: 'krx-name-mapping', market: 'KOSPI', tradingDate: '2026-12-04', collectedAt: '2026-12-04T09:00:00.000Z', total: 910, mapped: 910 })
  health.krx({ event: 'krx-name-mapping', market: 'KOSDAQ', tradingDate: '2026-12-04', total: 1750, mapped: 1750 })
  const row = health.snapshot().providers.find(item => item.provider === 'krx')
  assert.equal(row.status, 'Not Yet Collected'); assert.equal(row.succeededAt ?? null, null)
  assert.deepEqual([row.nameMapping.KOSPI.mapped, row.nameMapping.KOSDAQ.total], [910, 1750])
  // A later real collection failure is not masked by mapping evidence.
  health.krx({ event: 'krx-collection', endpoint: 'sto/stk_bydd_trd', result: 'error', code: 'KRX_UNAVAILABLE', latestDate: '2026-12-04', at: '2026-12-07T06:00:00Z' })
  health.krx({ event: 'krx-name-mapping', market: 'KOSPI', tradingDate: '2026-12-04', total: 910, mapped: 910 })
  assert.notEqual(health.snapshot().providers.find(item => item.provider === 'krx').status, 'Healthy')
})

test('yfinance is dated by the newest index session and lists the lagging symbol separately', async () => {
  const health = createProviderHealth()
  const read = (scope, tradingDate, status) => health.observe('yfinance', () => ({ status, reason: status === 'stale' ? 'provider-error' : null,
    tradingDate, collectedAt: '2026-12-05T00:00:00.000Z' }), scope)
  await read('SCHD', '2026-11-27', 'stale')
  await read('^GSPC', '2026-12-04', 'available')
  const row = health.snapshot().providers.find(item => item.provider === 'yfinance')
  assert.equal(row.status, 'Stale')
  assert.equal(row.observationDate, '2026-12-04')
  assert.deepEqual(row.laggingSymbols, [{ symbol: 'SCHD', observationDate: '2026-11-27' }])
})

test('provider rows survive a restart without a restored success reading as Healthy', async t => {
  const root = await mkdtemp(join(tmpdir(), 'health-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const stateFile = join(root, 'provider-health.json')
  const first = createProviderHealth({ stateFile })
  await first.observe('fx', () => ({ reference: { observationDate: '2026-12-04', collectedAt: '2026-12-05T00:00:00.000Z' } }))
  await assert.rejects(first.observe('ecos', () => { throw new ProviderError(504, 'PROVIDER_TIMEOUT') }))
  await first.flush()
  const rows = Object.fromEntries(createProviderHealth({ stateFile }).snapshot().providers.map(row => [row.provider, row]))
  assert.equal(rows.fx.status, 'Restored')
  assert.equal(rows.fx.observationDate, '2026-12-04')
  assert.equal(rows.ecos.status, 'Unavailable')
  assert.equal(rows.dart.status, 'Not Yet Collected')
})

test('an unpublished KRX session is reported as awaiting publication', () => {
  const health = createProviderHealth()
  health.krx({ event: 'krx-collection', endpoint: krxCollectionEndpoints[0], at: '2026-12-07T12:15:00.000Z', result: 'empty',
    latestDate: '2026-12-04', collectedAt: '2026-12-05T00:00:00.000Z', pendingPublication: true })
  const row = health.snapshot().providers.find(item => item.provider === 'krx')
  assert.equal(row.status, 'Pending Publication')
  assert.equal(row.observationDate, '2026-12-04')
})

test('KRX status is rebuilt from saved snapshots without an upstream call', async t => {
  const root = await mkdtemp(join(tmpdir(), 'krx-status-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = krxCollectionEndpoints[0]
  await writeFile(join(root, path.replaceAll('/', '-') + '.json'), JSON.stringify({ version: 1, history: [],
    data: { date: '2026-12-04', collectedAt: '2026-12-07T00:00:00.000Z', rows: [{}] },
    attempt: { date: '2026-12-07', at: '2026-12-07T12:15:00.000Z', result: 'empty' } }))
  const krx = createKrxProvider({ root, key: 'test', scheduledOnly: true, log: () => {},
    clock: () => Date.parse('2026-12-07T21:45:00Z'), fetchImpl: () => assert.fail('no upstream call expected') })
  const entries = await krx.cachedCollection()
  assert.equal(entries.length, 1)
  assert.equal(entries[0].pendingPublication, true)
  const health = createProviderHealth()
  for (const entry of entries) health.krx(entry)
  const row = health.snapshot().providers.find(item => item.provider === 'krx')
  assert.equal(row.status, 'Pending Publication')
  assert.equal(row.observationDate, '2026-12-04')
})

test('a restored failure keeps its count through an empty read and reports its recovery', async t => {
  const root = await mkdtemp(join(tmpdir(), 'health-incident-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const stateFile = join(root, 'provider-health.json')
  let now = Date.parse('2026-12-08T00:00:00Z')
  const first = createProviderHealth({ stateFile, clock: () => now, alertDelayMs: 1_000 })
  const fail = () => first.observe('fx', () => { throw new ProviderError(504, 'PROVIDER_TIMEOUT') })
  await assert.rejects(fail())
  now += 2_000
  await assert.rejects(fail())
  await first.flush()
  const health = createProviderHealth({ stateFile })
  const row = () => health.snapshot().providers.find(item => item.provider === 'fx')
  await health.observe('fx', () => ({ status: 'unavailable', reason: 'collecting' }))
  assert.equal(row().status, 'Unavailable')
  assert.equal(row().consecutiveFailures, 2)
  await health.observe('fx', () => ({ reference: { observationDate: '2026-12-04' } }))
  assert.deepEqual(health.snapshot().alerts.events.map(event => event.kind), ['recovery'])
})

test('a single failed KRX endpoint is reported as a partial collection', () => {
  const health = createProviderHealth()
  const entry = (endpoint, result, code) => health.krx({ event: 'krx-collection', endpoint, result, code, latestDate: result === 'available' ? '2026-12-07' : '2026-12-04' })
  for (const endpoint of krxCollectionEndpoints) entry(endpoint, endpoint === 'idx/kospi_dd_trd' ? 'error' : 'available', endpoint === 'idx/kospi_dd_trd' ? 'PROVIDER_TIMEOUT' : undefined)
  const row = health.snapshot().providers.find(item => item.provider === 'krx')
  assert.equal(row.status, 'Stale')
  assert.deepEqual(row.endpoints, { ok: 7, total: 8, failed: [{ endpoint: 'idx/kospi_dd_trd', code: 'PROVIDER_TIMEOUT' }] })
})

test('FRED and SEC rows: codes kept, unknown tickers ignored, Retry-After and stale answers reported', async () => {
  let now = Date.parse('2026-12-10T01:00:00Z')
  const health = createProviderHealth({ clock: () => now })
  const row = name => health.snapshot().providers.find(item => item.provider === name)
  await health.observe('fred', () => ({ indicators: [
    { id: 'a', value: 4.1, observationDate: '2026-12-08', collectedAt: '2026-12-10T00:59:00.000Z' },
    { id: 'b', value: 3.0, observationDate: '2026-11-01', collectedAt: '2026-12-10T00:59:00.000Z' }] }))
  assert.equal(row('fred').status, 'Healthy')
  assert.equal(row('fred').observationDate, '2026-12-08')
  assert.equal(row('fred').succeededAt, '2026-12-10T00:59:00.000Z')
  const fredError = Object.assign(new Error('x'), { code: 'FRED_RATE_LIMITED', statusCode: 503 })
  await assert.rejects(health.observe('fred', () => { throw fredError }))
  assert.equal(row('fred').status, 'Rate Limited')
  assert.equal(row('fred').errorCode, 'FRED_RATE_LIMITED')

  await assert.rejects(health.observe('sec', () => { throw new ProviderError(404, 'SEC_ISSUER_NOT_FOUND') }))
  assert.equal(row('sec').status, 'Not Yet Collected')
  const limited = Object.assign(new ProviderError(503, 'SEC_RATE_LIMITED'), { retryAfter: 600 })
  await assert.rejects(health.observe('sec', () => { throw limited }))
  assert.equal(row('sec').status, 'Rate Limited')
  assert.equal(row('sec').retryAfterAt, '2026-12-10T01:10:00.000Z')
  assert.equal(row('sec').nextRefreshAt, '2026-12-10T01:10:00.000Z')
  await health.observe('sec', () => ({ collectedAt: '2026-12-09T00:00:00.000Z', stale: true, staleReason: 'SEC_RATE_LIMITED',
    filings: [{ filedAt: '2026-12-05' }] }))
  assert.equal(row('sec').status, 'Rate Limited')
  now += 11 * 60_000
  assert.equal(row('sec').retryAfterAt, null) // an expired Retry-After is not shown
  await health.observe('sec', () => ({ collectedAt: new Date(now).toISOString(), filings: [{ filedAt: '2026-12-09' }] }))
  assert.equal(row('sec').status, 'Healthy')
  assert.equal(row('sec').observationDate, '2026-12-09')
  assert.deepEqual(row('sec').refresh, { mode: 'on-demand', ttlMs: 600_000 })
  assert.equal(row('sec').nextRefreshAt, new Date(now + 600_000).toISOString())
})

test('a cache hit does not move the last attempt, and KRX shows its next weekday collection slot', async () => {
  let now = Date.parse('2026-12-10T01:00:00Z')
  const health = createProviderHealth({ clock: () => now })
  const row = name => health.snapshot().providers.find(item => item.provider === name)
  const collected = { reference: { observationDate: '2026-12-09', collectedAt: '2026-12-10T01:00:00.000Z' } }
  await health.observe('ecos', () => withHealthMetadata({ ...collected }, { attempted: true, usedCache: false }))
  now += 60_000
  await health.observe('ecos', () => withHealthMetadata({ ...collected }, { attempted: false, usedCache: true }))
  assert.equal(row('ecos').attemptedAt, '2026-12-10T01:00:00.000Z')
  assert.equal(row('ecos').nextRefreshAt, '2026-12-10T01:05:00.000Z')
  now = Date.parse('2026-12-10T07:31:00Z') // Thu 16:31 KST, nothing collected yet -> the 21:15 probe
  assert.equal(row('krx').nextRefreshAt, '2026-12-10T12:15:00.000Z')
})

test('KRX shows the next morning slot only while the latest session is missing; US follows its installed timer', () => {
  let now = Date.parse('2026-12-14T23:11:00Z') // Tue 08:11 KST
  const health = createProviderHealth({ clock: () => now })
  const next = name => health.snapshot().providers.find(item => item.provider === name).nextRefreshAt
  const collected = (latestDate, endpoints = krxCollectionEndpoints) => endpoints.forEach(endpoint => health.krx({ event: 'krx-collection', endpoint,
    at: new Date(now).toISOString(), result: latestDate === '2026-12-14' ? 'available' : 'empty', latestDate, collectedAt: new Date(now).toISOString(), pendingPublication: true }))
  // One current dataset does not complete a session whose other datasets have no record.
  collected('2026-12-14', ['sto/stk_bydd_trd'])
  assert.equal(next('krx'), '2026-12-14T23:40:00.000Z')
  collected('2026-12-11')
  assert.equal(next('krx'), '2026-12-14T23:40:00.000Z')
  collected('2026-12-14')
  assert.equal(next('krx'), '2026-12-15T12:15:00.000Z')
  now = Date.parse('2026-12-31T03:00:00Z') // year end holiday, 2027 not covered: no invented time
  collected('2026-12-30')
  assert.equal(next('krx'), null)

  now = Date.parse('2026-12-14T23:11:00Z')
  assert.equal(next('yfinance'), '2026-12-15T01:00:00.000Z')
  const timer = readFileSync(new URL('../ops/us-market/finance-us-market.timer', import.meta.url), 'utf8')
  assert.equal(timer.match(/OnCalendar=\*-\*-\* ([\d,]+):00:00 Asia\/Seoul/)[1], usCollectionHours.map(hour => String(hour).padStart(2, '0')).join(','))
})

test('a restart keeps an active Retry-After', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'health-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const stateFile = join(dir, 'state.json')
  const now = Date.parse('2026-12-10T01:00:00Z')
  const first = createProviderHealth({ clock: () => now, stateFile })
  await assert.rejects(first.observe('sec', () => { throw Object.assign(new ProviderError(503, 'SEC_RATE_LIMITED'), { retryAfter: 600 }) }))
  await first.flush()
  const second = createProviderHealth({ clock: () => now + 60_000, stateFile })
  const row = second.snapshot().providers.find(item => item.provider === 'sec')
  assert.equal(row.status, 'Rate Limited')
  assert.equal(row.retryAfterAt, '2026-12-10T01:10:00.000Z')
})

test('start-up refreshes the restored ECOS and DART rows with one real observation each', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'health-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const stateFile = join(dir, 'state.json')
  await writeFile(stateFile, JSON.stringify({ providers: [
    { provider: 'ecos', status: 'Healthy', succeededAt: '2026-12-01T00:00:00.000Z' },
    { provider: 'dart', status: 'Healthy', succeededAt: '2026-12-01T00:00:00.000Z' }] }))
  const providerHealth = createProviderHealth({ stateFile, configured: { ecos: true, dart: true } })
  const before = providerHealth.snapshot().providers
  assert.deepEqual(before.filter(row => ['ecos', 'dart'].includes(row.provider)).map(row => row.status), ['Restored', 'Restored'])
  let ecosCalls = 0
  let catalogCalls = 0
  const dart = Object.assign(async () => ({}), { catalogCompanies: async () => { catalogCalls++; return [{ id: '1' }] } })
  const ecos = async () => { ecosCalls++; return { indicators: [{ status: 'published', observationDate: '2026-12-09', collectedAt: new Date().toISOString() }] } }
  const app = await buildApp({ logger: false, providerHealth, dart, ecos, warmProviders: true,
    membership: { verify: () => null, read: () => null } })
  t.after(() => app.close())
  await app.ready()
  await new Promise(resolve => setTimeout(resolve, 10))
  const rows = providerHealth.snapshot().providers
  assert.equal(rows.find(row => row.provider === 'ecos').status, 'Healthy')
  assert.equal(rows.find(row => row.provider === 'ecos').observationDate, '2026-12-09')
  assert.equal(rows.find(row => row.provider === 'dart').status, 'Healthy')
  assert.deepEqual([ecosCalls, catalogCalls], [1, 1])
})
