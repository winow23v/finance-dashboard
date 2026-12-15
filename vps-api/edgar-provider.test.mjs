import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSecProvider } from './edgar-provider.mjs'

const tickers = { 0: { cik_str: 1045810, ticker: 'NVDA', title: 'NVIDIA CORP' }, 1: { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' } }
const submissions = { filings: { recent: { form: ['10-K'], accessionNumber: ['0001045810-26-000001'], filingDate: ['2026-02-25'], primaryDocument: ['nvda.htm'], primaryDocDescription: ['10-K'] } } }
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers })
function setup(script) {
  const state = { now: 1_000_000, calls: [], step: 0 }
  const fetchImpl = async url => {
    state.calls.push(String(url))
    const answer = script(String(url), state)
    return answer instanceof Response ? answer : json(answer)
  }
  const sec = createSecProvider({ userAgent: 'Finance Dashboard ops@example.invalid', fetchImpl, clock: () => state.now, minGapMs: 0 })
  return { sec, state }
}
const ok = url => url.includes('company_tickers') ? tickers : url.includes('submissions') ? submissions : { facts: { 'us-gaap': {} } }

test('HTTP 429 stops every SEC request until the cool-down ends, and the answer carries Retry-After', async () => {
  let limitedOnce = true
  const { sec, state } = setup(url => { if (url.includes('company_tickers') && limitedOnce) { limitedOnce = false; return json({}, 429, { 'retry-after': '120' }) } return ok(url) })
  await assert.rejects(sec.filings('NVDA'), error => error.code === 'SEC_RATE_LIMITED' && error.retryAfter === 120)
  const afterFirst = state.calls.length
  for (const run of [() => sec.filings('NVDA'), () => sec.companyFacts('NVDA'), () => sec.filings('AAPL')]) {
    await assert.rejects(run(), error => error.code === 'SEC_RATE_LIMITED' && error.retryAfter <= 120)
  }
  assert.equal(state.calls.length, afterFirst, 'no SEC request while cooling down')
  state.now += 121_000
  assert.equal((await sec.filings('NVDA')).issuer, 'NVIDIA CORP')
})

test('a failed ticker-list load is not a permanent failure', async () => {
  let first = true
  const { sec, state } = setup(url => {
    if (url.includes('company_tickers') && first) { first = false; return json({}, 503) }
    return ok(url)
  })
  await assert.rejects(sec.filings('NVDA'), error => error.code === 'SEC_UNAVAILABLE')
  assert.equal((await sec.filings('NVDA')).filings.length, 1, 'the next request asks SEC again and succeeds')
  assert.ok(state.calls.some(url => url.includes('submissions')))
})

test('a 403 rate-threshold page is a rate limit, any other 403 is an access problem with a longer cool-down', async () => {
  const rate = setup(() => new Response('<html>Request Rate Threshold Exceeded</html>', { status: 403 }))
  await assert.rejects(rate.sec.filings('NVDA'), error => error.code === 'SEC_RATE_LIMITED' && error.retryAfter === 600)
  const denied = setup(() => new Response('<html>Undeclared Automated Tool</html>', { status: 403 }))
  await assert.rejects(denied.sec.filings('NVDA'), error => error.code === 'SEC_ACCESS_DENIED' && error.retryAfter === 1800)
})

test('the last good data is served while SEC refuses, with its own collection time', async () => {
  let refuse = false
  const { sec, state } = setup(url => refuse ? json({}, 429) : ok(url))
  const first = await sec.filings('NVDA')
  state.now += 11 * 60_000 // past the 10 minute cache
  refuse = true
  const second = await sec.filings('NVDA')
  assert.equal(second.collectedAt, first.collectedAt, 'stale data keeps its original timestamp')
  const calls = state.calls.length
  assert.equal((await sec.filings('NVDA')).collectedAt, first.collectedAt)
  assert.equal(state.calls.length, calls, 'cool-down: nothing is sent while blocked')
  await assert.rejects(sec.filings('AAPL'), error => error.code === 'SEC_RATE_LIMITED', 'an issuer never loaded has no stale data')
})

test('concurrent requests for the same issuer share one SEC request per document', async () => {
  const { sec, state } = setup(ok)
  await Promise.all([sec.filings('NVDA'), sec.filings('NVDA'), sec.companyFacts('NVDA'), sec.companyFacts('NVDA')])
  const count = part => state.calls.filter(url => url.includes(part)).length
  assert.deepEqual([count('company_tickers'), count('submissions'), count('companyfacts')], [1, 1, 1])
})

test('requests to SEC stay at least minGap apart', async () => {
  const times = []
  const sec = createSecProvider({ userAgent: 'x ops@example.invalid', minGapMs: 40, fetchImpl: async url => {
    times.push(Date.now()); return json(String(url).includes('company_tickers') ? tickers : String(url).includes('submissions') ? submissions : { facts: {} })
  } })
  await Promise.all([sec.filings('NVDA'), sec.companyFacts('NVDA')])
  for (let index = 1; index < times.length; index++) assert.ok(times[index] - times[index - 1] >= 35)
})

import { buildApp } from './server.mjs'
test('the API answers a SEC limit as 503 with the code and a Retry-After header, never as a generic 500', async t => {
  const state = { now: 5_000_000 }
  const sec = createSecProvider({ userAgent: 'Finance Dashboard ops@example.invalid', clock: () => state.now, minGapMs: 0,
    fetchImpl: async () => new Response('{}', { status: 429, headers: { 'retry-after': '90' } }) })
  const membership = { verify: token => token === 'a.b.c' ? { id: 'member' } : null, read: () => ({ status: 'approved' }), isAdmin: () => false }
  const app = await buildApp({ logger: false, membership, sec })
  t.after(() => app.close())
  const response = await app.inject({ url: '/api/v1/disclosures/us?symbol=NVDA', headers: { authorization: 'Bearer a.b.c' } })
  assert.equal(response.statusCode, 503)
  assert.equal(response.json().code, 'SEC_RATE_LIMITED')
  assert.equal(response.headers['retry-after'], '90')
  assert.equal(response.headers['access-control-expose-headers'], 'Retry-After', 'the browser may read Retry-After across origins')
  const second = await app.inject({ url: '/api/v1/disclosures/us?symbol=NVDA', headers: { authorization: 'Bearer a.b.c' } })
  assert.equal(second.json().code, 'SEC_RATE_LIMITED')
})

import { buildUsAnalysis } from './edgar-financials-provider.mjs'
test('an answer served from old data says so: filings keep their time and carry stale, facts carry the time they were loaded', async () => {
  let refuse = false
  const { sec, state } = setup(url => refuse ? json({}, 429) : ok(url))
  const fresh = await sec.filings('NVDA')
  assert.equal(fresh.stale, undefined)
  const factsAt = new Date(state.now).toISOString()
  await sec.companyFacts('NVDA')
  state.now += 7 * 3_600_000 // both caches expired
  refuse = true
  const oldFilings = await sec.filings('NVDA')
  assert.equal(oldFilings.stale, true)
  assert.equal(oldFilings.staleReason, 'SEC_RATE_LIMITED')
  assert.equal(oldFilings.collectedAt, fresh.collectedAt)
  const oldFacts = await sec.companyFacts('NVDA')
  assert.equal(oldFacts.staleSince, factsAt)
  const row = (start, end, val) => ({ form: '10-K', start, end, val, filed: end.slice(0, 4) + '-12-31' })
  const series = (a, b) => ({ units: { USD: [row('2024-01-01', '2024-12-31', a), row('2025-01-01', '2025-12-31', b)] } })
  const facts = { facts: { 'us-gaap': { Revenues: series(100, 120), OperatingIncomeLoss: series(20, 30), NetIncomeLoss: series(15, 25),
    NetCashProvidedByUsedInOperatingActivities: series(18, 28), PaymentsToAcquirePropertyPlantAndEquipment: series(5, 6) } },
    staleSince: factsAt, staleReason: 'SEC_RATE_LIMITED' }
  const analysis = buildUsAnalysis(facts, 'NVDA', new Date(state.now))
  assert.ok(analysis, 'the fixture is enough for an analysis')
  assert.equal(analysis.collectedAt, factsAt, 'the collection time is when the facts were loaded, not now')
  assert.equal(analysis.stale, true)
  assert.equal(analysis.staleReason, 'SEC_RATE_LIMITED')
  assert.equal(buildUsAnalysis({ ...facts, staleSince: undefined, staleReason: undefined }, 'NVDA', new Date(state.now)).stale, undefined)
})

test('the cool-down survives a restart: a new process makes no SEC request until it ends', async () => {
  const stateFile = join(mkdtempSync(join(tmpdir(), 'sec-cooldown-')), 'cooldown.json')
  const build = (state, script) => createSecProvider({ userAgent: 'Finance Dashboard ops@example.invalid', stateFile, clock: () => state.now, minGapMs: 0,
    fetchImpl: async url => { state.calls.push(String(url)); return script(String(url)) } })
  const first = { now: 5_000_000, calls: [] }
  await assert.rejects(build(first, () => json({}, 429, { 'retry-after': '300' })).filings('NVDA'), error => error.code === 'SEC_RATE_LIMITED')
  const second = { now: first.now + 60_000, calls: [] }
  const restarted = build(second, url => json(ok(url)))
  await assert.rejects(restarted.filings('NVDA'), error => error.code === 'SEC_RATE_LIMITED' && error.retryAfter === 240)
  assert.equal(second.calls.length, 0, 'the restarted provider did not contact SEC')
  second.now += 241_000
  assert.equal((await restarted.filings('NVDA')).issuer, 'NVIDIA CORP')
})

test('an unreadable or implausible cool-down file is ignored', async () => {
  for (const content of ['not json', JSON.stringify({ until: 9e15, code: 'SEC_RATE_LIMITED' }), JSON.stringify({ until: 5_100_000, code: 'OTHER' })]) {
    const stateFile = join(mkdtempSync(join(tmpdir(), 'sec-cooldown-')), 'cooldown.json')
    writeFileSync(stateFile, content)
    const state = { now: 5_000_000, calls: [] }
    const sec = createSecProvider({ userAgent: 'Finance Dashboard ops@example.invalid', stateFile, clock: () => state.now, minGapMs: 0,
      fetchImpl: async url => { state.calls.push(String(url)); return json(ok(String(url))) } })
    assert.equal((await sec.filings('NVDA')).issuer, 'NVIDIA CORP')
  }
})

test('the last good answers survive a restart, so a block right after it does not leave the screen empty', async () => {
  const stateFile = join(mkdtempSync(join(tmpdir(), 'sec-')), 'cooldown.json')
  let now = 1_000_000, refuse = false
  const calls = []
  const start = () => createSecProvider({ userAgent: 'x ops@example.invalid', minGapMs: 0, stateFile, clock: () => now,
    fetchImpl: async url => { calls.push(String(url)); return refuse ? json({}, 429) : json(ok(String(url))) } })
  const first = await start().companyFacts('NVDA')
  const sent = calls.length
  assert.deepEqual(await start().companyFacts('NVDA'), first)
  assert.equal(calls.length, sent, 'a restart inside the cache lifetime asks SEC for nothing')
  now += 7 * 3_600_000
  refuse = true
  const kept = await start().companyFacts('NVDA')
  assert.equal(kept.staleReason, 'SEC_RATE_LIMITED')
  assert.equal(kept.staleSince, new Date(1_000_000).toISOString())
  now += 8 * 24 * 3_600_000
  await assert.rejects(start().companyFacts('NVDA'), error => error.code === 'SEC_RATE_LIMITED', 'too old to show')
})
