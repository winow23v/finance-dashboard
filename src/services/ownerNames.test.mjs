import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'react') return { shortCircuit: true, url: 'data:text/javascript,export const useSyncExternalStore = () => 0; export const useEffect = () => {}' }
  if (specifier === './apiFinanceService') return { shortCircuit: true, url: 'data:text/javascript,export class FinanceApiError extends Error {}; export const getJson = () => {}; export const getTossUsAnalysis = () => {}; export const getUsAnalysis = () => {}' }
  // usOwnerData must get the same module instance the assertions read.
  if (specifier === './symbolNames') return next('./symbolNames.ts', context)
  return next(specifier, context)
} })
const saved = []
globalThis.localStorage = { getItem: () => null, setItem: (key, value) => saved.push(value) }
const { cachedName, forgetOwnerNames, rememberNames, rememberOwnerNames } = await import('./symbolNames.ts')

test('owner-only names stay in memory and are gone after an account switch', async () => {
  const listing = { market: 'US', symbol: 'PLTR' }
  rememberOwnerNames([[listing, '팔란티어']])
  assert.equal(cachedName(listing), '팔란티어')
  assert.equal((await import('./symbolNames.ts')).publicName(listing), undefined)
  rememberNames([[{ market: 'KR', symbol: '005930' }, '삼성전자']])
  await new Promise(resolve => setTimeout(resolve, 650))
  assert.equal(saved.length, 1)
  assert.doesNotMatch(saved[0], /PLTR|팔란티어/)
  forgetOwnerNames()
  assert.equal(cachedName(listing), undefined)
})

{
  const { loadOwnerUsNames, setUsOwner } = await import('./usOwnerData.ts')
  const names = await import('./symbolNames.ts')
  test('Toss names are read for the owner only, kept in memory only and dropped with the role', async () => {
    const written = []
    globalThis.localStorage = { getItem: () => null, setItem: (...args) => void written.push(args) }
    const asked = []
    const read = async query => { asked.push(query); return { names: { NVDA: '엔비디아' } } }
    setUsOwner(false)
    await loadOwnerUsNames(['NVDA'], read)
    assert.deepEqual(asked, [])
    setUsOwner(true)
    await loadOwnerUsNames(['NVDA', 'NVDA', 'bad symbol'], read)
    await loadOwnerUsNames(['NVDA'], read)
    assert.deepEqual(asked, ['NVDA'])
    assert.equal(names.ownerName({ market: 'US', symbol: 'NVDA' }), '엔비디아')
    await new Promise(resolve => setTimeout(resolve, 600))
    assert.deepEqual(written, [])
    setUsOwner(false)
    assert.equal(names.ownerName({ market: 'US', symbol: 'NVDA' }), undefined)
  })
}
