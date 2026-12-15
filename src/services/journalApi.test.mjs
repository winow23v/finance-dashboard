import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server, api
before(async () => {
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, ws: false, watch: null } })
  api = await server.ssrLoadModule('/src/services/journalApi.ts')
})
after(() => server.close())

const draft = (extra = {}) => ({ accountKind: 'paper', basisDate: '2026-12-15', title: ' 한 줄 ', reason: '', strategy: '', plan: '', review: '  ', signalBasis: '', note: '', tags: [' a ', 'a', '', 'b'], ...extra })

test('the body sends cleared texts as null, trims, dedupes tags, and takes the stock from the trade when linked', () => {
  const body = api.entryBody(draft({ stock: { market: 'KR', exchange: 'XKRX', symbol: '005930', name: '삼성전자' } }))
  assert.deepEqual([body.title, body.reason, body.review, body.tags, body.tradeId, body.symbol], ['한 줄', null, null, ['a', 'b'], null, '005930'])
  const linked = api.entryBody(draft({ tradeId: '11111111-1111-4111-8111-111111111111', stock: { market: 'KR', exchange: 'XKRX', symbol: '005930', name: 'x' } }))
  assert.equal(linked.symbol, undefined, 'a linked entry never sends its own stock')
  assert.equal(api.entryBody(draft({ tags: Array.from({ length: 12 }, (_, i) => 't' + i) })).tags.length, 8)
})

test('an unreadable entry or page is refused rather than shown as empty', () => {
  const entry = { id: 'e1', revision: 2, accountKind: 'challenge', basisDate: '2026-12-15', title: 'x', tags: ['a', 3], createdAt: '2026-12-15T00:00:00Z', updatedAt: '2026-12-15T00:00:00Z', reason: null }
  const parsed = api.parseEntry(entry)
  assert.deepEqual([parsed.tags, parsed.reason, parsed.title], [['a'], undefined, 'x'])
  assert.throws(() => api.parseEntry({ ...entry, accountKind: 'other' }))
  assert.throws(() => api.parseEntry({ ...entry, basisDate: '2026/12/15' }))
  assert.throws(() => api.parsePage({ entries: 'x', total: 1 }))
  assert.equal(api.parsePage({ entries: [entry], total: 1, hasMore: false }).entries.length, 1)
})

test('every refusal has its own wording', () => {
  const texts = ['EMPTY_ENTRY', 'INVALID_ENTRY', 'FUTURE_DATE', 'TRADE_NOT_FOUND', 'ENTRY_NOT_FOUND', 'REVISION_CONFLICT', 'JOURNAL_LIMIT', 'JOURNAL_UNAVAILABLE']
    .map(code => api.journalMessage(new api.JournalError(code)))
  assert.equal(new Set(texts).size, texts.length)
  assert.ok(!texts.includes(api.journalMessage(new Error('x'))))
})
