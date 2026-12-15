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

// A fake journal server with the database's rules: a repeated request id returns the stored entry, other content under it is refused.
function fakeServer() {
  const rows = new Map(), byRequest = new Map(), calls = []
  const state = { drop: 0, refuse: 0 }
  const entryOf = (row) => ({ id: row.id, revision: row.revision, accountKind: row.body.accountKind, basisDate: row.body.basisDate, title: row.body.title ?? undefined, reason: row.body.reason ?? undefined, tags: row.body.tags, createdAt: '2026-12-15T00:00:00Z', updatedAt: '2026-12-15T00:00:00Z' })
  globalThis.fetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : {}
    calls.push([options.method, body.requestId, body.entry?.title])
    if (state.refuse) { state.refuse--; return Response.json({ code: 'EMPTY_ENTRY' }, { status: 400 }) }
    let response
    if (options.method === 'POST') {
      const known = byRequest.get(body.requestId)
      if (known && JSON.stringify(known.body) !== JSON.stringify(body.entry)) response = Response.json({ code: 'REQUEST_CHANGED' }, { status: 409 })
      else if (known) response = Response.json({ entry: entryOf(known) })
      else { const row = { id: 'e' + (rows.size + 1), revision: 1, body: body.entry }; rows.set(row.id, row); byRequest.set(body.requestId, row); response = Response.json({ entry: entryOf(row) }) }
    } else {
      const row = rows.get(String(url).split('/').pop())
      if (row.revision !== body.revision) response = Response.json({ code: 'REVISION_CONFLICT' }, { status: 409 })
      else { row.body = body.entry; row.revision++; response = Response.json({ entry: entryOf(row) }) }
    }
    if (state.drop) { state.drop--; throw new TypeError('connection lost') }
    return response
  }
  return { rows, calls, state }
}
const transportReady = async () => { const transport = await server.ssrLoadModule('/src/services/memberTransport.ts'); transport.setMemberSession(undefined, undefined); transport.setMemberSession('a.b.c', 'user-1') }

test('a lost answer: the same content is retried under the same request and recorded once', async () => {
  await transportReady()
  const fake = fakeServer(); fake.state.drop = 1
  const pending = { requestId: 'r1' }
  await assert.rejects(api.saveNewEntry('user-1', pending, draft()))
  assert.ok(pending.sent && !pending.created)
  const entry = await api.saveNewEntry('user-1', pending, draft())
  assert.equal(fake.rows.size, 1)
  assert.equal(entry.id, 'e1')
})

test('a lost answer, then an edit: the first save is confirmed and the edit is stored as an update (nothing lost, nothing duplicated)', async () => {
  await transportReady()
  const fake = fakeServer(); fake.state.drop = 1
  const pending = { requestId: 'r2' }
  await assert.rejects(api.saveNewEntry('user-1', pending, draft({ title: '처음' })))
  const entry = await api.saveNewEntry('user-1', pending, draft({ title: '고친 뒤' }))
  assert.equal(fake.rows.size, 1)
  assert.equal(entry.title, '고친 뒤')
  assert.equal(fake.rows.get('e1').body.title, '고친 뒤')
  assert.equal(entry.revision, 2)
  // Saving again without changes records nothing more.
  await api.saveNewEntry('user-1', pending, draft({ title: '고친 뒤' }))
  assert.equal(fake.rows.get('e1').revision, 2)
})

test('an edit after a lost answer whose confirmation also fails keeps everything pending and does not report success', async () => {
  await transportReady()
  const fake = fakeServer(); fake.state.drop = 2
  const pending = { requestId: 'r3' }
  await assert.rejects(api.saveNewEntry('user-1', pending, draft({ title: 'a' })))
  await assert.rejects(api.saveNewEntry('user-1', pending, draft({ title: 'b' })))
  assert.ok(!pending.created)
  const entry = await api.saveNewEntry('user-1', pending, draft({ title: 'b' }))
  assert.equal([fake.rows.size, entry.title].join(), '1,b')
})

test('a refusal that recorded nothing does not make the next save recover the old content', async () => {
  await transportReady()
  const fake = fakeServer(); fake.state.refuse = 1
  const pending = { requestId: 'r4' }
  await assert.rejects(api.saveNewEntry('user-1', pending, draft({ title: '' })), error => error.code === 'EMPTY_ENTRY')
  assert.equal(pending.sent, undefined)
  const entry = await api.saveNewEntry('user-1', pending, draft({ title: '채움' }))
  assert.deepEqual([fake.rows.size, entry.title], [1, '채움'])
  assert.ok(fake.calls.every(call => call[2] !== ''), 'the refused content was never replayed')
})

test('the server refusing changed content under a used request is shown, never treated as saved', async () => {
  await transportReady()
  const fake = fakeServer()
  await api.createEntry('user-1', 'r5', draft({ title: '하나' }))
  await assert.rejects(api.createEntry('user-1', 'r5', draft({ title: '다른' })), error => error.code === 'REQUEST_CHANGED')
  assert.equal(fake.rows.get('e1').body.title, '하나')
})
