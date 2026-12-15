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

test('a late answer never puts an older ledger, or a closed account, back on screen', async () => {
  respond = answer
  await api.loadPortfolio('user-1', true)
  const paper = api.portfolioView().data.paper
  const held = []
  respond = () => new Promise(resolve => held.push(state => resolve(Response.json({ account: state }))))
  const first = api.topUp('user-1', paper, 'r1', 100_000)
  const second = api.topUp('user-1', paper, 'r2', 100_000)
  held[1](account('paper', { revision: 3 }))
  await second
  held[0](account('paper', { revision: 2 }))
  await first
  assert.equal(api.portfolioView().data.paper.revision, 3)
  const current = api.portfolioView().data.paper
  const late = api.topUp('user-1', current, 'r3', 100_000)
  const restart = api.resetAccount('user-1', current)
  held[3](account('paper', { id: 'paper-2' }))
  await restart
  held[2](account('paper', { revision: 4 }))
  await late
  assert.equal(api.portfolioView().data.paper.id, 'paper-2')
  assert.throws(() => api.parseAccount(account('paper', { status: 'closed' })))
})

test('after an unanswered write the ledger is read again, not taken from a read already on its way', async () => {
  respond = answer
  await api.loadPortfolio('user-1', true)
  const paper = api.portfolioView().data.paper
  const reads = []
  respond = (url, options) => {
    if (options.method === 'POST') throw new TypeError('connection lost')
    return new Promise(resolve => reads.push(revision => resolve(Response.json({ real: account('real'), paper: account('paper', { revision }) }))))
  }
  const early = api.loadPortfolio('user-1', true)
  await assert.rejects(api.topUp('user-1', paper, 'r1', 100_000))
  await new Promise(resolve => setTimeout(resolve))
  assert.equal(reads.length, 2, 'a new read starts')
  reads[1](2)
  reads[0](1)
  await early
  await api.loadPortfolio('user-1')
  assert.equal(api.portfolioView().data.paper.revision, 2)
})

test('an unreadable record refuses the whole answer instead of changing the totals', () => {
  assert.throws(() => api.parseAccount(account('paper', { transactions: [{ id: 'z' }] })))
  const trade = { id: 't', market: 'KR', exchange: 'XKRX', symbol: '005930', name: null, side: 'buy', date: '2026-12-15', quantity: 1, price: 100, fee: 0, tax: 0,
    currency: 'KRW', fxRate: null, fxDate: null, memo: null, tags: [] }
  assert.equal(api.parseAccount(account('paper', { transactions: [trade] })).transactions[0].fxRate, undefined)
})
