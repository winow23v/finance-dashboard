import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSecProvider } from './edgar-provider.mjs'
import { buildApp } from './server.mjs'

test('approved members get official industry codes only; an unknown name stays absent', async t => {
  const calls = []
  const sec = createSecProvider({ userAgent: 'test', minGapMs: 0, fetchImpl: async url => {
    calls.push(String(url))
    if (String(url).endsWith('company_tickers.json')) return Response.json({ 0: { ticker: 'DELL', cik_str: 1571996, title: 'Dell' } })
    return Response.json({ sic: '3571', sicDescription: 'Electronic Computers', filings: {} })
  } })
  const membership = { verify: token => token === 'a.b.c' ? { id: 'member' } : null, read: () => ({ status: 'approved' }), isAdmin: () => false }
  const app = await buildApp({ logger: false, membership, sec })
  t.after(() => app.close())
  const request = { method: 'POST', url: '/api/v1/market/watchlist/industries', payload: { items: [
    { market: 'US', exchange: 'XNYS', symbol: 'DELL' }, { market: 'US', exchange: 'ARCX', symbol: 'XLK' }] } }
  assert.equal((await app.inject(request)).statusCode, 401)
  assert.equal(calls.length, 0)
  const response = await app.inject({ ...request, headers: { authorization: 'Bearer a.b.c' } })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json(), { items: [{ market: 'US', symbol: 'DELL', system: 'SIC', code: '3571', name: 'Electronic Computers' }] })
})
