import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let server, kinds
before(async () => {
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, ws: false, watch: null } })
  kinds = await server.ssrLoadModule('/src/services/searchKind.ts')
})
after(() => server.close())

test('each source maps to the same two kinds, and an unclassified one stays unknown', () => {
  for (const market of ['KOSPI', 'KOSDAQ']) assert.equal(kinds.krxKind(market), 'STOCK')
  for (const market of ['ETF', 'ETN']) assert.equal(kinds.krxKind(market), 'ETP')
  for (const type of ['STOCK', 'ADR', 'REIT']) assert.equal(kinds.usKind(type), 'STOCK')
  for (const type of ['ETF', 'ETN']) assert.equal(kinds.usKind(type), 'ETP')
  assert.equal(kinds.usKind('OTHER'), undefined)
  assert.equal(kinds.krxKind('KONEX'), undefined)
  assert.equal(kinds.builtInKind({ market: 'US', symbol: 'VOO' }), 'ETP')
  assert.equal(kinds.builtInKind({ market: 'US', symbol: 'TSLA' }), 'STOCK')
  assert.equal(kinds.builtInKind({ market: 'KR', symbol: '005930' }), 'STOCK')
  assert.equal(kinds.builtInKind({ market: 'US', symbol: 'QQQ' }), undefined)
})

test('the scopes: stocks only, funds only, and everything with menus and unknowns under 전체', () => {
  const entries = ['/stock/kr/005930', '/stock/US/ARCX/VOO', '/stock/US/US/QQQ', '/economy', '/stock/kr/0184E0'].map(href => ({ href }))
  const hrefs = (scope, reported = new Map()) => kinds.filterByScope(entries, scope, reported).map(entry => entry.href)
  assert.equal(hrefs('ALL').length, 5)
  assert.deepEqual(hrefs('STOCK'), ['/stock/kr/005930'])
  assert.deepEqual(hrefs('ETP'), ['/stock/US/ARCX/VOO'])
  // A provider's answer classifies the built-in or watchlist copy that is shown instead of its own row.
  const reported = kinds.reportedKinds([{ market: 'US', symbol: 'QQQ', kind: 'ETP' }, { market: 'KR', symbol: '0184E0', kind: 'ETP' }, { market: 'US', symbol: 'XYZ' }])
  assert.equal(reported.size, 2)
  assert.deepEqual(hrefs('ETP', reported), ['/stock/US/ARCX/VOO', '/stock/US/US/QQQ', '/stock/kr/0184E0'])
  // What was learned stays on the entry, for the recently-viewed list.
  assert.equal(kinds.filterByScope(entries, 'ALL', reported)[2].kind, 'ETP')
})
