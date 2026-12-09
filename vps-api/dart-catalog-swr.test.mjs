import assert from 'node:assert/strict'
import { test } from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { createDartProvider } from './dart-provider.mjs'

const archive = zipSync({ 'CORPCODE.xml': strToU8('<?xml version="1.0"?><result><list><corp_code>00126380</corp_code><corp_name>삼성전자</corp_name><stock_code>005930</stock_code></list></result>') })

test('an expired company catalog is served at once while it refreshes in the background; a failed refresh keeps it', async () => {
  let now = 1_000_000, catalogCalls = 0, releaseRefresh, mode = 'ok'
  const fetchImpl = async rawUrl => {
    assert.ok(new URL(rawUrl).pathname.endsWith('corpCode.xml'))
    catalogCalls++
    if (mode === 'slow') await new Promise(resolve => { releaseRefresh = resolve })
    if (mode === 'fail') return new Response(null, { status: 502 })
    return new Response(archive)
  }
  const dart = createDartProvider({ key: 'test-key', fetchImpl, clock: () => now })
  assert.equal((await dart({ q: '005930' })).companies.length, 1)
  assert.equal(catalogCalls, 1)

  now += 61 * 60_000
  mode = 'slow'
  const started = performance.now()
  const served = await dart({ q: '삼성' })
  assert.equal(served.companies.length, 1, 'the old catalog answers while the download is still pending')
  assert.ok(performance.now() - started < 500)
  await new Promise(resolve => setTimeout(resolve, 1100)) // the shared limiter spaces calls by 1 s, so the refresh starts after that
  assert.equal(catalogCalls, 2)
  await dart({ q: '삼성' })
  assert.equal(catalogCalls, 2, 'one refresh at a time')
  mode = 'ok'; releaseRefresh(); await new Promise(resolve => setTimeout(resolve, 20))

  now += 61 * 60_000
  mode = 'fail'
  assert.equal((await dart({ q: '삼성' })).companies.length, 1)
  await new Promise(resolve => setTimeout(resolve, 1200)) // the shared limiter spaces calls by 1 s
  const afterFailure = catalogCalls
  assert.equal((await dart({ q: '삼성' })).companies.length, 1, 'a failed refresh keeps the previous catalog')
  assert.equal(catalogCalls, afterFailure, 'and is not retried for a minute')
})
