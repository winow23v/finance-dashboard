import assert from 'node:assert/strict'
import { test } from 'node:test'
import { summarise } from './har-summary.mjs'

const entry = (method, path, at, wait, time, status = 200) => ({ startedDateTime: new Date(Date.UTC(2026, 11, 9, 0, 0, 0, at)).toISOString(),
  request: { method, url: 'https://api.example.test' + path + '?secret=1' }, response: { status }, timings: { wait }, time })

test('counts repeats, failures and serial starts without exposing query strings', () => {
  const result = summarise({ log: { entries: [
    entry('GET', '/api/v1/session', 0, 300, 320), entry('GET', '/api/v1/watchlist', 330, 310, 330),
    entry('POST', '/api/v1/market/watchlist/observations', 700, 600, 650), entry('POST', '/api/v1/market/watchlist/observations', 705, 500, 560),
    entry('GET', '/api/v1/toss/stream/latest', 1500, 20, 25, 403), entry('GET', '/static/app.js', 0, 1, 1),
  ] } })
  assert.equal(result.requests, 5)
  assert.deepEqual(result.repeated.map(item => [item.endpoint, item.count]), [['POST /api/v1/market/watchlist/observations', 2]])
  assert.equal(result.endpoints.find(item => item.endpoint.includes('toss')).failures, 1)
  assert.equal(result.cheapestAuthenticatedWaitMs, 300)
  assert.equal(result.serialStarts, 3)
  assert.ok(!JSON.stringify(result).includes('secret'))
})
