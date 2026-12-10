import assert from 'node:assert/strict'
import { test } from 'node:test'
import { companyComments, createCompanyComments } from './company-comments-provider.mjs'
import { buildApp } from './server.mjs'

const bases = new Set(['revenue', 'plan', 'theme', 'unverified'])
const levels = new Set(['dart-segments', 'dart-report', 'web-sources', 'model-knowledge'])
const required = ['symbol', 'market', 'sector', 'businessSummary', 'aiComment', 'keyDrivers', 'watchPoints', 'sourceReferences', 'sourceDate', 'generatedAt', 'updatedAt']

test('every stored comment is complete, 60-150 characters, uniquely keyed and honest about its evidence', () => {
  const keys = new Set()
  for (const entry of companyComments) {
    for (const field of required) assert.ok(field in entry, `${entry.key} lacks ${field}`)
    assert.equal(entry.key, entry.market + ':' + entry.symbol)
    assert.ok(!keys.has(entry.key), 'duplicate ' + entry.key); keys.add(entry.key)
    assert.ok(entry.market === 'KR' ? /^[0-9A-Z]{6}$/.test(entry.symbol) : /^[A-Z]{1,5}(?:-[A-Z])?$/.test(entry.symbol), entry.key)
    const length = [...entry.aiComment].length
    assert.ok(length >= 60 && length <= 150, `${entry.key} comment is ${length} characters`)
    assert.ok(levels.has(entry.verification), entry.key)
    for (const item of [...entry.keyDrivers, ...entry.watchPoints]) assert.ok(item.text && bases.has(item.basis), entry.key)
    assert.ok(entry.watchPoints.length > 0, entry.key)
    if (entry.verification === 'model-knowledge') assert.deepEqual(entry.sourceReferences, [], entry.key)
    else {
      assert.ok(entry.sourceReferences.length > 0, entry.key)
      for (const ref of entry.sourceReferences) assert.ok(/^https?:\/\//.test(ref.url) && /^\d{4}-\d{2}-\d{2}$/.test(ref.accessedAt), entry.key)
    }
    if (entry.verification.startsWith('dart-')) assert.ok(entry.sourceReferences.some(ref => ref.kind === 'filing'), entry.key)
    if (entry.kind === 'etf') assert.ok(entry.etf?.index && entry.etf.holdings && entry.etf.features, entry.key)
  }
})

test('reading never generates: a symbol without an entry is reported missing, shared entries are returned as stored', () => {
  let calls = 0
  const comments = createCompanyComments({ generator: () => { calls++ } })
  const { items } = comments([{ market: 'KR', symbol: '005930' }, { market: 'KR', symbol: '999999' }])
  assert.equal(items[0].status, 'available'); assert.equal(items[0].verificationLabel, '공시 부문 매출 확인')
  assert.deepEqual(items[1], { key: 'KR:999999', market: 'KR', symbol: '999999', status: 'missing' })
  assert.equal(calls, 0)
})

test('the comments route is owner-only and validates listings', async t => {
  let owner = false
  const membership = { verify: token => token === 'a.b.c' ? { id: 'u1' } : null, read: () => ({ status: 'approved' }), isAdmin: () => owner }
  const app = await buildApp({ logger: false, membership })
  t.after(() => app.close())
  const request = (body, headers = { authorization: 'Bearer a.b.c' }) => app.inject({ method: 'POST', url: '/api/v1/companies/comments', headers, payload: body })
  const body = { listings: [{ market: 'US', symbol: 'NVDA' }] }
  assert.equal((await request(body, {})).statusCode, 401)
  assert.equal((await request(body)).statusCode, 403)
  owner = true
  assert.equal((await request({ listings: [{ market: 'JP', symbol: 'X' }] })).statusCode, 400)
  const ok = await request(body)
  assert.equal(ok.statusCode, 200); assert.equal(ok.json().items[0].kind, 'company')
})
