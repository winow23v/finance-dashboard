import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'react') return { shortCircuit: true, url: 'data:text/javascript,export const useSyncExternalStore = () => 0' }
  return next(specifier, context)
} })
const saved = []
globalThis.localStorage = { getItem: () => null, setItem: (key, value) => saved.push(value) }
const { cachedName, forgetOwnerNames, rememberNames, rememberOwnerNames } = await import('./symbolNames.ts')

test('owner-only names stay in memory and are gone after an account switch', async () => {
  const listing = { market: 'US', symbol: 'PLTR' }
  rememberOwnerNames([[listing, '팔란티어']])
  assert.equal(cachedName(listing), '팔란티어')
  rememberNames([[{ market: 'KR', symbol: '005930' }, '삼성전자']])
  await new Promise(resolve => setTimeout(resolve, 650))
  assert.equal(saved.length, 1)
  assert.doesNotMatch(saved[0], /PLTR|팔란티어/)
  forgetOwnerNames()
  assert.equal(cachedName(listing), undefined)
})
