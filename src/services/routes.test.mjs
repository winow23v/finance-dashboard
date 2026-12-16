import assert from 'node:assert/strict'
import test from 'node:test'
import { href, isPageId, legacyHashPath, pageOfPath, pagePath, parentOf, readEntry, staticPageIds } from './routes.ts'

test('every page id survives the round trip through its path', () => {
  for (const id of ['overview', 'domestic', 'global', 'watchlist', 'portfolio', 'economy', 'settings', 'settings/fx',
    'stock/KR/XKRX/005930', 'stock/US/XNAS/AAPL', 'stock/US/XNYS/BRK-B', 'index/kospi', 'economy/fx/USD/KRW']) {
    assert.equal(pageOfPath(href(id)), id, id)
  }
  assert.equal(pagePath('stock/KR/XKRX/005930'), 'stock/kr/005930')
  assert.equal(pagePath('stock/US/XNAS/AAPL'), 'stock/us/XNAS/AAPL')
  assert.equal(pageOfPath('/market/kr/'), 'domestic')
  assert.equal(pageOfPath('/finance/portfolio', '/finance/'), 'portfolio')
})

test('the root and unknown paths fall back to the start screen', () => {
  for (const path of ['/', '/nope', '/stock/us/AAPL', '/stock/kr/', '/market/jp', '/privacy']) assert.equal(pageOfPath(path), undefined, path)
})

test('old hash links move to paths, sign-in fragments and information layers do not', () => {
  assert.equal(legacyHashPath('#stock/KR/XKRX/005930'), '/stock/kr/005930')
  assert.equal(legacyHashPath('#domestic'), '/market/kr')
  assert.equal(legacyHashPath('#economy/fx/USD/KRW'), '/economy/fx/USD/KRW')
  for (const hash of ['', '#privacy', '#sources', '#main-content', '#access_token=abc&refresh_token=def', '#error=access_denied&error_description=x']) {
    assert.equal(legacyHashPath(hash), undefined, hash)
  }
})

test('every screen with a fixed address gets its own page at build time', () => {
  for (const id of staticPageIds) {
    assert.ok(isPageId(id), id)
    assert.equal(pageOfPath('/' + pagePath(id)), id, id)
  }
  for (const id of ['overview', 'domestic', 'settings/fx', 'compare/ab', 'index/kospi']) assert.ok(staticPageIds.includes(id), id)
})

test('the header back button has a parent inside the app, and none on top-level screens', () => {
  const parents = { 'stock/KR/XKRX/005930': 'domestic', 'stock/US/XNAS/AAPL': 'global', 'index/kosdaq': 'domestic', 'index/spx': 'global',
    'economy/fx/USD/KRW': 'economy', 'compare/ab': 'compare', members: 'settings', providers: 'settings', trends: 'overview' }
  for (const [id, parent] of Object.entries(parents)) assert.equal(parentOf(id), parent, id)
  for (const id of ['overview', 'domestic', 'global', 'watchlist', 'portfolio', 'challenge', 'journal', 'compare', 'economy', 'settings']) assert.equal(parentOf(id), undefined, id)
})

test('only known values of a screen entry parameter are read', () => {
  const previous = globalThis.location
  try {
    globalThis.location = { search: '?account=paper' }
    assert.equal(readEntry('account', ['real', 'paper']), 'paper')
    globalThis.location = { search: '?account=other' }
    assert.equal(readEntry('account', ['real', 'paper']), undefined)
  } finally { globalThis.location = previous }
})
