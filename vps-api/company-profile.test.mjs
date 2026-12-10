import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildProfile, createCompanyProfiles } from './company-profile-provider.mjs'
import { buildApp } from './server.mjs'

const mapping = { status: 'exact-code', issuer: { corpCode: '00126380', name: '삼성전자' }, sector: 'non-financial',
  sectorEvidence: { source: 'OPEN DART company.json induty_code', code: '264', collectedAt: '2026-12-01T00:00:00Z' } }
const row = (member, name, revenue) => ({ member, name, revenue, operatingIncome: null, decimals: '-6' })
const segments = { status: 'available', receipt: '20250311001085', filedAt: '2025-03-11', year: '2024', fiscalEnd: '2024-12-31', periods: [
  { start: '2024-01-01', end: '2024-12-31', scope: 'consolidated', basis: 'operating-segments',
    segments: [row('a', 'DX 부문', 600), row('b', 'DS 부문', 300), row('c', 'SDC', 100)], reconciling: [row('r', '조정', -50)] }] }

test('profile summary is a fixed template over filed segment shares; nothing without collected data', () => {
  const profile = buildProfile('005930', { mapping, years: [{}], segments })
  assert.equal(profile.summary, '주요 사업부문: DX 부문 60.0%, DS 부문 30.0%, SDC 10.0% (2024년 사업보고서 연결, 부문 합계 대비)')
  assert.deepEqual(profile.industry, { code: '264', group: '비금융업', source: 'OPEN DART company.json induty_code' })
  assert.deepEqual(profile.source, { name: 'OPEN DART 사업보고서 XBRL', receiptId: '20250311001085', filedAt: '2025-03-11' })
  const noSegments = buildProfile('105560', { mapping, years: [{}], segments: { status: 'not-provided' } })
  assert.equal(noSegments.summary, null); assert.equal(noSegments.segmentStatus, 'not-provided')
  assert.deepEqual(buildProfile('000001', { mapping: { status: 'unverified' }, years: [] }), { symbol: '000001', status: 'not-collected' })
})

test('profiles are read from the cache only, memoized, and a failing read is reported per symbol', async () => {
  const reads = []
  const profiles = createCompanyProfiles({ clock: () => Date.parse('2026-12-10T01:00:00Z'),
    readFinancials: async (symbol, day) => { reads.push([symbol, day]); if (symbol === '999999') throw new Error('x'); return { mapping, years: [{}], segments } } })
  const first = await profiles(['005930', '999999'])
  assert.deepEqual(first.items.map(item => item.status), ['available', 'unavailable'])
  await profiles(['005930'])
  assert.deepEqual(reads, [['005930', '2026-12-10'], ['999999', '2026-12-10']])
})

test('the profile route is owner-only and validates symbols', async t => {
  let owner = false
  const membership = { verify: token => token === 'a.b.c' ? { id: 'u1' } : null, read: () => ({ status: 'approved' }), isAdmin: () => owner }
  const app = await buildApp({ logger: false, membership,
    memberKrx: { cachedMarketObservation: async () => null, cachedIssue: async () => null },
    dart: { readCachedFinancials: async () => ({ mapping, years: [{}], segments }) } })
  t.after(() => app.close())
  const request = (body, headers = { authorization: 'Bearer a.b.c' }) => app.inject({ method: 'POST', url: '/api/v1/companies/kr/profiles', headers, payload: body })
  assert.equal((await request({ symbols: ['005930'] }, {})).statusCode, 401)
  const denied = await request({ symbols: ['005930'] })
  assert.equal(denied.statusCode, 403); assert.equal(denied.json().code, 'ADMIN_REQUIRED')
  owner = true
  assert.equal((await request({ symbols: ['../x'] })).statusCode, 400)
  const ok = await request({ symbols: ['005930'] })
  assert.equal(ok.statusCode, 200)
  assert.match(ok.json().items[0].summary, /DX 부문 60\.0%/)
})

test('owner-only mode: approved non-owner members are refused on every member route, the session route still answers', async t => {
  let owner = false
  const membership = { verify: token => token === 'a.b.c' ? { id: 'u1' } : null, read: () => ({ status: 'approved' }), isAdmin: () => owner,
    register: async () => ({ status: 'approved' }), watchlist: async () => [] }
  const app = await buildApp({ logger: false, membership, ownerOnly: true })
  t.after(() => app.close())
  const headers = { authorization: 'Bearer a.b.c' }
  const denied = await app.inject({ url: '/api/v1/watchlist', headers })
  assert.equal(denied.statusCode, 403); assert.equal(denied.json().code, 'OWNER_ONLY_MODE')
  assert.equal((await app.inject({ url: '/api/v1/session', headers })).statusCode, 200)
  owner = true
  assert.equal((await app.inject({ url: '/api/v1/watchlist', headers })).statusCode, 200)
})
