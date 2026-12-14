import assert from 'node:assert/strict'
import test from 'node:test'
import { analyticsId, cleanParams, createAnalytics, setActiveClient, track } from './analytics.ts'

test('stays off without both the flag and a well-formed ID', () => {
  for (const [flag, id] of [[undefined, 'G-ABC123'], ['0', 'G-ABC123'], ['1', ''], ['1', 'UA-1'], ['1', undefined]]) assert.equal(analyticsId(flag, id), undefined)
  assert.equal(analyticsId('1', 'G-ABC123'), 'G-ABC123')
})

test('only listed parameters with listed values are kept', () => {
  assert.deepEqual(cleanParams('watchlist_add', { market: 'KR', symbol: '005930', feature_name: 'menu' }), { market: 'KR' })
  assert.deepEqual(cleanParams('stock_search', { feature_name: '삼성전자' }), {})
  assert.deepEqual(cleanParams('theme_change', { theme: 'dark', email: 'a@b.c' }), { theme: 'dark' })
})

test('one page_view per screen, without symbols, exchanges or queries', () => {
  const sent = []
  const client = createAnalytics({ measurementId: 'G-TEST1', origin: 'https://fin.example', command: (...args) => sent.push(args) })
  client.configure()
  for (const page of ['overview', 'overview', 'stock/KR/XKRX/005930', 'stock/US/XNAS/AAPL', 'economy/fx/USD/KRW', 'members']) client.page(page)
  setActiveClient(client)
  track('watchlist_add', { market: 'US', symbol: 'AAPL' })
  setActiveClient(undefined)
  track('watchlist_add', { market: 'US' })
  const names = sent.filter(args => args[0] === 'event').map(args => args[1])
  assert.equal(names.filter(name => name === 'page_view').length, 5)
  assert.equal(names.filter(name => name === 'watchlist_add').length, 1)
  assert.equal(names.filter(name => name === 'stock_detail_view').length, 2)
  assert.doesNotMatch(JSON.stringify(sent), /005930|AAPL|XKRX|XNAS|USD|members/)
  assert.equal(sent.find(args => args[0] === 'config')[2].send_page_view, false)
  // Consent, the made-up address and "no automatic page_view" must all be queued before 'js' starts the Google tag.
  const at = name => sent.findIndex(args => args[0] === name)
  assert.ok(at('consent') < at('js') && at('set') < at('js') && at('js') < at('config'))
  assert.equal(sent[at('set')][1].send_page_view, false)
  assert.equal(sent[at('set')][1].page_location.endsWith('/other'), true)
})
