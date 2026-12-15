import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createServer } from 'vite'

let server, api, transport, cleanup
const stored = new Map()
const kept = ['finance.watchlist', 'finance.settings', 'finance.fx', 'finance.analytics-consent', 'sb-auth-token',
  'finance.portfolio.other-member', 'finance.performance.acc-1']
const account = (kind, extra = {}) => ({ id: kind + '-1', kind, revision: 1, transactions: [], cash: [], ...extra })
const answer = () => Response.json({ real: account('real'), paper: account('paper') })
const fill = () => {
  stored.clear()
  for (const key of [...cleanup.legacyPortfolioKeys('user-1'), ...kept]) stored.set(key, 'x')
}
let respond

before(async () => {
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, ws: false, watch: null } })
  api = await server.ssrLoadModule('/src/services/portfolioApi.ts')
  transport = await server.ssrLoadModule('/src/services/memberTransport.ts')
  cleanup = await server.ssrLoadModule('/src/storage/portfolioCleanup.ts')
  globalThis.window = { localStorage: { removeItem: key => stored.delete(key), setItem: () => assert.fail('the ledger is never written to the browser') }, dispatchEvent: () => true }
  globalThis.fetch = async (url, options) => respond(String(url), options)
})
after(() => server.close())
beforeEach(() => {
  transport.setMemberSession(undefined, undefined)
  transport.setMemberSession('a.b.c', 'user-1')
  fill()
})

test('old browser ledgers are removed only after the accounts were read, and nothing else is', async () => {
  for (const failure of [() => Response.json({ code: 'PORTFOLIO_UNAVAILABLE' }, { status: 503 }), () => Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 }),
    () => { throw new TypeError('offline') }, () => Response.json({ real: account('real') })]) {
    respond = failure
    const size = stored.size
    await api.loadPortfolio('user-1', true)
    assert.deepEqual([api.portfolioView().failed, api.portfolioView().data, stored.size], [true, undefined, size])
  }
  respond = answer
  await api.loadPortfolio('user-1', true)
  assert.equal(api.portfolioView().failed, false)
  assert.deepEqual([...stored.keys()].sort(), [...kept].sort())
  await api.loadPortfolio('user-1', true)
  assert.equal(stored.size, kept.length, 'repeating it removes nothing more')
})

test('a write changes the screen only when confirmed, and another member sees nothing of it', async () => {
  respond = answer
  await api.loadPortfolio('user-1', true)
  const paper = api.portfolioView().data.paper
  respond = (url, options) => options.method === 'POST' ? Response.json({ code: 'INSUFFICIENT_CASH', date: '2026-12-15' }, { status: 409 }) : answer()
  await assert.rejects(api.topUp('user-1', paper, 'r1', 100_000), error => error.code === 'INSUFFICIENT_CASH' && /2026-12-15/.test(api.portfolioMessage(error)))
  assert.equal(api.portfolioView().data.paper.cash.length, 0)
  const topped = account('paper', { revision: 2, cash: [{ id: 'c', kind: 'initial_topup', amount: 100_000, date: '2026-12-15', createdAt: 'x' }] })
  respond = (url, options) => options.method === 'POST' ? Response.json({ account: topped }) : answer()
  await api.topUp('user-1', paper, 'r2', 100_000)
  assert.equal(api.principalOf(api.portfolioView().data.paper.cash), 100_000)
  transport.setMemberSession('a.b.c', 'user-2')
  assert.equal(api.portfolioView().data, undefined)
})

test('an unreadable record refuses the whole answer instead of changing the totals', () => {
  assert.throws(() => api.parseAccount(account('paper', { transactions: [{ id: 'z' }] })))
  const trade = { id: 't', market: 'KR', exchange: 'XKRX', symbol: '005930', name: null, side: 'buy', date: '2026-12-15', quantity: 1, price: 100, fee: 0, tax: 0,
    currency: 'KRW', fxRate: null, fxDate: null, memo: null, tags: [] }
  assert.equal(api.parseAccount(account('paper', { transactions: [trade] })).transactions[0].fxRate, undefined)
})
