import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

// The module imports the browser API client by extensionless path; only its error class is needed here.
registerHooks({ resolve(specifier, context, next) {
  if (specifier === './apiFinanceService') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(
    'export class FinanceApiError extends Error { constructor(status) { super(); this.status = status } }\nexport const getJson = () => {}; export const getTossUsAnalysis = () => {}; export const getUsAnalysis = () => {}') }
  if (specifier === './symbolNames') return { shortCircuit: true, url: 'data:text/javascript,export const rememberOwnerNames = () => {}; export const forgetOwnerNames = () => {}' }
  return next(specifier, context)
} })
const { loadUsAnalysis, parseUsSearch, searchUsListings, setUsOwner, usListingDetail } = await import('./usOwnerData.ts')

const signal = new AbortController().signal
const toss = { status: 'available', source: 'Toss' }, yahoo = { status: 'available', source: 'Yahoo' }
const sources = answer => { const calls = []; return { calls,
  toss: async () => { calls.push('toss'); if (answer instanceof Error) throw answer; return answer },
  yahoo: async () => { calls.push('yahoo'); return yahoo } } }

test('owner reads Toss first and falls back to the whole yfinance history', async () => {
  setUsOwner(true)
  for (const [answer, expected, calls] of [[toss, toss, ['toss']], [new Error('down'), yahoo, ['toss', 'yahoo']],
    [{ status: 'unavailable', reason: 'not-published' }, yahoo, ['toss', 'yahoo']]]) {
    const s = sources(answer)
    assert.equal(await loadUsAnalysis('PLTR', signal, s), expected)
    assert.deepEqual(s.calls, calls)
  }
})

test('other accounts never call Toss, for history or search', async () => {
  setUsOwner(false)
  const s = sources(toss)
  assert.equal(await loadUsAnalysis('PLTR', signal, s), yahoo)
  assert.deepEqual(s.calls, ['yahoo'])
  assert.equal(await searchUsListings('pltr', signal), null)
})

test('search rows are validated and labelled with exchange and type', () => {
  const result = parseUsSearch({ status: 'ready', total: 2, items: [{ symbol: 'PLTR', name: '팔란티어', exchange: 'NASDAQ', type: 'STOCK' }, { symbol: '../x', name: 'bad', exchange: 'X', type: 'X' }] })
  assert.equal(result.items.length, 1)
  assert.equal(usListingDetail(result.items[0]), 'PLTR · NASDAQ · 주식')
  assert.throws(() => parseUsSearch({}))
})
