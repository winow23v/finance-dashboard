// The real migration (PGlite), membership provider and routes together. Only Supabase's HTTP front is stood in for.
// Privileges against non-superuser roles and two-session concurrency: ops/supabase/test-security.py (native PostgreSQL).
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { createMembership } from './membership-provider.mjs'
import { rateForDate } from './portfolio-provider.mjs'
import { buildApp } from './server.mjs'

const admin = '00000000-0000-4000-8000-000000000001'
const alice = '00000000-0000-4000-8000-000000000002'
const bob = '00000000-0000-4000-8000-000000000003'
const pending = '00000000-0000-4000-8000-000000000004'
const users = { admin, alice, bob, pending }
const auth = token => ({ authorization: 'Bearer ' + token + '.' + Buffer.from(JSON.stringify({
  sub: users[token], iss: 'https://example.supabase.co/auth/v1', aud: 'authenticated', role: 'authenticated',
  exp: Math.floor(Date.now() / 1000) + 600,
})).toString('base64url') + '.signature' })

const day = offset => new Date(Date.now() + 9 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10)
const today = day(0)
let rates = [{ observationDate: day(-30), rate: 1300 }, { observationDate: day(-3), rate: 1400 }, { observationDate: day(-1), rate: 1500 }]
let fxDown = false
const fx = { async history() {
  if (fxDown) throw new Error('down')
  return { points: rates, source: { name: 'Frankfurter v2', agency: 'European Central Bank (ECB)' } }
} }

let db, app, offline = false
before(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz,
      raw_app_meta_data jsonb, is_anonymous boolean not null default false);
    create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
    grant usage on schema auth to authenticated, anon;
  `)
  for (const file of ['202611210001_finance_members.sql', '202611210002_finance_member_service_grants.sql', '202612160001_finance_portfolio.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8'))
  }
  for (const [name, id] of Object.entries(users)) {
    await db.query('insert into auth.users(id, email) values ($1, $2)', [id, name + '@example.test'])
    await db.query('insert into public.finance_members(user_id, email, status) values ($1, $2, $3)', [id, name + '@example.test', 'pending'])
  }
  const membership = createMembership({
    url: 'https://example.supabase.co', publicKey: 'sb_publishable_fixture-public', secretKey: 'sb_secret_fixture-server', adminId: admin,
    fetchImpl: async (url, request) => {
      if (url.pathname === '/auth/v1/user') {
        const name = request.headers.Authorization.split(' ')[1].split('.')[0]
        return Response.json({ id: users[name], email: name + '@example.test', email_confirmed_at: '2026-01-01', app_metadata: { provider: 'google' } })
      }
      if (url.pathname === '/rest/v1/finance_members') {
        const id = url.searchParams.get('user_id').slice(3)
        return Response.json([{ user_id: id, email: 'x@example.test', status: id === pending ? 'pending' : 'approved' }])
      }
      const operation = /^\/rest\/v1\/rpc\/finance_portfolio_(read|trade|topup|reset)$/.exec(url.pathname)?.[1]
      assert.ok(operation, url.pathname)
      if (offline) return Response.json({}, { status: 404 })
      assert.equal(request.headers.apikey, 'sb_secret_fixture-server')
      const args = Object.entries(JSON.parse(request.body))
      try {
        const result = await db.transaction(async tx => {
          await tx.exec('set local role service_role')
          return (await tx.query(`select public.finance_portfolio_${operation}(${args.map(([key], index) => `${key} => $${index + 1}`).join(', ')}) as result`,
            args.map(([, value]) => value !== null && typeof value === 'object' ? JSON.stringify(value) : value))).rows[0].result
        })
        return Response.json(result)
      } catch (error) {
        return Response.json({ message: error.message }, { status: 400 })
      }
    },
  })
  app = await buildApp({ logger: false, membership, fx, memberRateLimit: 10_000 })
})
after(async () => { await app?.close(); await db?.close() })

let address = 0
const request = (user, method, url, payload) => app.inject({ url, method, payload, headers: user ? auth(user) : {},
  remoteAddress: `10.${address >> 16 & 255}.${address >> 8 & 255}.${address++ & 255}` })
const read = async user => (await request(user, 'GET', '/api/v1/portfolio')).json()
const paperOf = async user => (await read(user)).paper
const topup = (user, account, amount = 1_000_000, requestId = randomUUID()) =>
  request(user, 'POST', `/api/v1/portfolio/${account}/topups`, { requestId, amount })
const kr = (side, quantity, price, extra = {}) => ({ market: 'KR', exchange: 'XKRX', symbol: '005930', name: '삼성전자', side, date: today, quantity, price, ...extra })
const us = (side, quantity, price, extra = {}) => ({ market: 'US', exchange: 'XNAS', symbol: 'AAPL', name: 'Apple', side, date: today, quantity, price, ...extra })
const add = (user, account, trade, requestId = randomUUID()) =>
  request(user, 'POST', `/api/v1/portfolio/${account}/transactions`, { requestId, trade })
const edit = (user, account, id, revision, trade) => request(user, 'PATCH', `/api/v1/portfolio/${account}/transactions/${id}`, { revision, trade })
const drop = (user, account, id, revision) => request(user, 'DELETE', `/api/v1/portfolio/${account}/transactions/${id}?revision=${revision}`)
const reset = (user, account, revision) => request(user, 'POST', `/api/v1/portfolio/${account}/reset`, { revision })
const code = response => [response.statusCode, response.json().code]
// Top-ups are dated today; tests of past trades move them back.
const backdate = (account, date) => db.query('update public.finance_portfolio_cash_ledger set value_date = $2 where account_id = $1', [account, date])
async function fresh(user) {
  const paper = await paperOf(user)
  return paper.cash.length || paper.transactions.length ? (await reset(user, paper.id, paper.revision)).json().account : paper
}

test('accounts open empty, per member, and only for approved members', async () => {
  assert.equal((await request(undefined, 'GET', '/api/v1/portfolio')).statusCode, 401)
  assert.equal((await request('pending', 'GET', '/api/v1/portfolio')).statusCode, 403)
  const first = await read('alice')
  assert.deepEqual([first.real.kind, first.paper.kind], ['real', 'paper'])
  for (const account of [first.real, first.paper]) assert.deepEqual([account.transactions, account.cash, account.status], [[], [], 'active'])
  assert.equal((await read('alice')).paper.id, first.paper.id)
  assert.notEqual((await read('bob')).paper.id, first.paper.id)
})

test('no member reaches another member\'s account', async () => {
  const { paper, real } = await read('alice')
  await topup('alice', paper.id)
  const trade = (await add('alice', paper.id, kr('buy', 1, 1000))).json().account
  for (const response of [
    await topup('bob', paper.id), await add('bob', paper.id, kr('buy', 1, 1000)), await add('bob', real.id, kr('buy', 1, 1000)),
    await edit('bob', paper.id, trade.transactions[0].id, trade.revision, kr('buy', 2, 1000)),
    await drop('bob', paper.id, trade.transactions[0].id, trade.revision), await reset('bob', paper.id, trade.revision),
  ]) assert.deepEqual(code(response), [404, 'ACCOUNT_NOT_FOUND'])
  // A trade id of another account is not found through one's own account either.
  const mine = await paperOf('bob')
  assert.deepEqual(code(await drop('bob', mine.id, trade.transactions[0].id, mine.revision)), [404, 'TRADE_NOT_FOUND'])
  assert.equal((await paperOf('alice')).transactions.length, 1)
})

test('top-ups: allowed amounts only, repeats recorded once, never on the real account', async () => {
  const paper = await fresh('alice')
  for (const amount of [1, -100_000, 200_000, 20_000_000, '100000', null]) assert.equal((await topup('alice', paper.id, amount)).statusCode, 400)
  const id = randomUUID()
  assert.equal((await topup('alice', paper.id, 100_000, id)).statusCode, 200)
  const again = await topup('alice', paper.id, 100_000, id)
  assert.equal(again.statusCode, 200)
  assert.equal(again.json().account.cash.length, 1)
  assert.deepEqual(code(await topup('alice', paper.id, 500_000, id)), [409, 'REQUEST_REUSED'])
  const next = (await topup('alice', paper.id, 500_000)).json().account
  assert.deepEqual(next.cash.map(row => [row.kind, row.amount, row.date]), [['initial_topup', 100_000, today], ['topup', 500_000, today]])
  assert.deepEqual(code(await topup('alice', (await read('alice')).real.id)), [400, 'PAPER_ONLY'])
})

test('a practice account cannot overspend, oversell, trade ahead of its money or in the future', async () => {
  const paper = await fresh('alice')
  assert.deepEqual(code(await add('alice', paper.id, kr('buy', 1, 1000))), [409, 'INSUFFICIENT_CASH'])
  await topup('alice', paper.id, 100_000)
  assert.deepEqual(code(await add('alice', paper.id, kr('buy', 1, 100_001))), [409, 'INSUFFICIENT_CASH'])
  assert.deepEqual(code(await add('alice', paper.id, kr('buy', 1, 99_000, { fee: 600, tax: 500 }))), [409, 'INSUFFICIENT_CASH'])
  const before = await paperOf('alice')
  assert.deepEqual([before.transactions.length, before.revision], [0, paper.revision + 1], 'a refusal stores nothing')
  assert.equal((await add('alice', paper.id, kr('buy', 10, 9000))).statusCode, 200)
  assert.deepEqual(code(await add('alice', paper.id, kr('sell', 11, 9000))), [409, 'OVERSELL'])
  assert.deepEqual(code(await add('alice', paper.id, kr('buy', 1, 1000, { date: day(1) }))), [400, 'FUTURE_DATE'])
  // Before the first top-up there was no money.
  assert.deepEqual(code(await add('alice', paper.id, kr('buy', 1, 1000, { date: day(-1) }))), [409, 'INSUFFICIENT_CASH'])
  for (const bad of [{ quantity: 0 }, { quantity: -1 }, { price: -1 }, { price: 0 }, { date: '2026-02-30' }, { currency: 'USD' }, { fxRate: 1 }]) {
    assert.equal((await add('alice', paper.id, { ...kr('buy', 1, 1000), ...bad })).statusCode, 400, JSON.stringify(bad))
  }
})

test('the same request arriving twice records one trade, even after that trade was removed', async () => {
  const paper = await fresh('alice')
  await topup('alice', paper.id)
  const id = randomUUID()
  const first = (await add('alice', paper.id, kr('buy', 1, 1000), id)).json().account
  const second = (await add('alice', paper.id, kr('buy', 1, 1000), id)).json().account
  assert.equal(second.transactions.length, 1)
  assert.equal(second.revision, first.revision)
  assert.deepEqual(code(await add('alice', paper.id, kr('buy', 2, 1000), id)), [409, 'REQUEST_REUSED'])
  const removed = (await drop('alice', paper.id, first.transactions[0].id, first.revision)).json().account
  assert.equal(removed.transactions.length, 0)
  assert.equal((await add('alice', paper.id, kr('buy', 1, 1000), id)).json().account.transactions.length, 0)
  assert.equal((await drop('alice', paper.id, first.transactions[0].id, first.revision)).statusCode, 200, 'a repeated removal is harmless')
})

test('requests sent together cannot spend the same cash or sell the same shares twice', async () => {
  const paper = await fresh('alice')
  await topup('alice', paper.id, 100_000)
  const buys = await Promise.all(Array.from({ length: 5 }, () => add('alice', paper.id, kr('buy', 1, 60_000))))
  assert.equal(buys.filter(response => response.statusCode === 200).length, 1)
  const sells = await Promise.all(Array.from({ length: 5 }, () => add('alice', paper.id, kr('sell', 1, 60_000))))
  assert.equal(sells.filter(response => response.statusCode === 200).length, 1)
})

test('changing or removing a past trade replays the whole ledger and refuses what no longer adds up', async () => {
  let paper = await fresh('alice')
  await topup('alice', paper.id, 100_000)
  await backdate(paper.id, day(-5))
  await add('alice', paper.id, kr('buy', 10, 9000, { date: day(-4) }))
  await add('alice', paper.id, kr('sell', 10, 12_000, { date: day(-3) }))
  paper = (await add('alice', paper.id, kr('buy', 10, 11_500, { date: day(-2), symbol: '000660' }))).json().account
  const [buy, sell, later] = paper.transactions
  // Removing the first buy leaves a sale without shares; removing the sale leaves the later buy without cash.
  assert.deepEqual(code(await drop('alice', paper.id, buy.id, paper.revision)), [409, 'OVERSELL'])
  const short = await drop('alice', paper.id, sell.id, paper.revision)
  assert.deepEqual(code(short), [409, 'INSUFFICIENT_CASH'])
  assert.equal(short.json().date, day(-2))
  assert.deepEqual(code(await edit('alice', paper.id, buy.id, paper.revision, kr('buy', 5, 10_000, { date: day(-4) }))), [409, 'OVERSELL'])
  assert.deepEqual(code(await edit('alice', paper.id, later.id, paper.revision - 1, kr('buy', 1, 1000, { symbol: '000660' }))), [409, 'REVISION_CONFLICT'])
  assert.deepEqual(code(await drop('alice', paper.id, later.id, paper.revision - 1)), [409, 'REVISION_CONFLICT'])
  assert.equal((await paperOf('alice')).revision, paper.revision)
  const changed = await edit('alice', paper.id, later.id, paper.revision, kr('buy', 2, 11_000, { date: day(-1), symbol: '000660', memo: '수정', tags: ['분할매수'] }))
  assert.equal(changed.statusCode, 200)
  const row = changed.json().account.transactions.at(-1)
  assert.deepEqual([row.quantity, row.price, row.date, row.memo, row.tags], [2, 11_000, day(-1), '수정', ['분할매수']])
  // A past trade may be recorded where cash and shares allow it.
  assert.equal((await add('alice', paper.id, kr('buy', 1, 1000, { date: day(-5) }))).statusCode, 200)
})

test('US trades take the server\'s rate for their day, keep it, and are paid from won cash', async () => {
  let paper = await fresh('alice')
  await topup('alice', paper.id, 1_000_000)
  await backdate(paper.id, day(-10))
  paper = (await add('alice', paper.id, us('buy', 2, 100, { date: day(-2), fee: 1 }))).json().account
  const trade = paper.transactions[0]
  assert.deepEqual([trade.currency, trade.fxRate, trade.fxDate], ['USD', 1400, day(-3)], 'never a publication after the trade date')
  assert.match(trade.fxSource, /ECB/)
  // 1,000,000 - 201 × 1400 = 718,600 won left.
  assert.equal((await add('alice', paper.id, kr('buy', 1, 718_600))).statusCode, 200)
  assert.deepEqual(code(await add('alice', paper.id, kr('buy', 1, 1))), [409, 'INSUFFICIENT_CASH'])
  rates = rates.map(point => ({ ...point, rate: point.rate + 100 }))
  const revision = (await paperOf('alice')).revision
  const edited = (await edit('alice', paper.id, trade.id, revision, us('buy', 1, 100, { date: day(-2) }))).json().account
  assert.equal(edited.transactions[0].fxRate, 1400, 'the recorded rate is not replaced by a newer one')
  // No publication within reach of the day: a practice trade is refused, a real one is recorded without a rate.
  assert.deepEqual(code(await add('alice', paper.id, us('buy', 1, 1, { date: day(-200) }))), [503, 'FX_UNAVAILABLE'])
  fxDown = true
  assert.deepEqual(code(await add('alice', paper.id, us('buy', 1, 1))), [503, 'FX_UNAVAILABLE'])
  const { real } = await read('alice')
  const unrated = (await add('alice', real.id, us('buy', 1, 1))).json().account.transactions.at(-1)
  assert.equal(unrated.fxRate, null)
  fxDown = false
})

test('the real ledger has no cash limit, refuses new short sales and lets a record be removed', async () => {
  const { real } = await read('bob')
  assert.equal((await add('bob', real.id, kr('buy', 5, 70_000, { date: day(-100) }))).statusCode, 200)
  let account = (await add('bob', real.id, kr('sell', 5, 80_000, { date: day(-50) }))).json().account
  assert.deepEqual(code(await add('bob', real.id, kr('sell', 1, 80_000))), [409, 'OVERSELL'])
  account = (await drop('bob', real.id, account.transactions[0].id, account.revision)).json().account
  assert.equal(account.transactions.length, 1)
  // The leftover sale does not block recording something else.
  assert.equal((await add('bob', real.id, kr('buy', 1, 1000, { symbol: '000660' }))).statusCode, 200)
})

test('a short left by a removed record cannot be used to sell shares that are not held', async () => {
  const { real } = await read('admin')
  const stock = { symbol: '035720' }
  await add('admin', real.id, kr('buy', 10, 1000, { ...stock, date: day(-9) }))
  await add('admin', real.id, kr('sell', 10, 1000, { ...stock, date: day(-8) }))
  let account = (await add('admin', real.id, kr('buy', 10, 1000, { ...stock, date: day(-7) }))).json().account
  account = (await drop('admin', real.id, account.transactions[0].id, account.revision)).json().account
  // The books now read -10, then 0: nothing is held, so nothing can be sold.
  assert.deepEqual(code(await add('admin', real.id, kr('sell', 10, 1000, { ...stock, date: day(-6) }))), [409, 'OVERSELL'])
  assert.deepEqual(code(await add('admin', real.id, kr('sell', 1, 1000, { ...stock, date: day(-8) }))), [409, 'OVERSELL'])
  // Restoring the missing purchase is still possible.
  assert.equal((await add('admin', real.id, kr('buy', 10, 1000, { ...stock, date: day(-9) }))).statusCode, 200)
})

test('a request repeated after a reset never brings the closed account back', async () => {
  const paper = await fresh('alice')
  const [money, order] = [randomUUID(), randomUUID()]
  await topup('alice', paper.id, 100_000, money)
  const filled = (await add('alice', paper.id, kr('buy', 1, 1000), order)).json().account
  await reset('alice', paper.id, filled.revision)
  assert.deepEqual(code(await topup('alice', paper.id, 100_000, money)), [409, 'ACCOUNT_CLOSED'])
  assert.deepEqual(code(await add('alice', paper.id, kr('buy', 1, 1000), order)), [409, 'ACCOUNT_CLOSED'])
  assert.deepEqual(code(await drop('alice', paper.id, filled.transactions[0].id, filled.revision)), [409, 'ACCOUNT_CLOSED'])
})

test('numbers sent as something else are refused, not converted', async () => {
  const { real } = await read('bob')
  for (const bad of [{ quantity: true }, { quantity: '1' }, { price: null }, { price: '10' }, { fee: null }, { tax: false }]) {
    assert.deepEqual(code(await add('bob', real.id, { ...kr('buy', 1, 1000), ...bad })), [400, 'INVALID_TRADE'], JSON.stringify(bad))
  }
  assert.equal((await request('bob', 'POST', `/api/v1/portfolio/${real.id}/reset`, { revision: '1' })).statusCode, 400)
  // Wrapping the trade or the whole body in an array must not slip past the check.
  const url = `/api/v1/portfolio/${real.id}/transactions`
  const wrapped = { ...kr('buy', 1, 1000), quantity: '1' }
  for (const payload of [{ requestId: randomUUID(), trade: [wrapped] }, [{ requestId: randomUUID(), trade: wrapped }]]) {
    assert.deepEqual(code(await request('bob', 'POST', url, payload)), [400, 'INVALID_TRADE'])
  }
})

test('reset opens an empty paper account, keeps the old one and touches nothing else', async () => {
  const paper = await fresh('alice')
  await topup('alice', paper.id)
  const filled = (await add('alice', paper.id, kr('buy', 1, 1000))).json().account
  const real = (await read('alice')).real
  const bobs = await read('bob')
  assert.deepEqual(code(await reset('alice', paper.id, filled.revision - 1)), [409, 'REVISION_CONFLICT'])
  assert.deepEqual(code(await reset('alice', real.id, real.revision)), [400, 'PAPER_ONLY'])
  const opened = (await reset('alice', paper.id, filled.revision)).json().account
  assert.notEqual(opened.id, paper.id)
  assert.deepEqual([opened.cash, opened.transactions], [[], []])
  assert.equal((await reset('alice', paper.id, filled.revision)).json().account.id, opened.id, 'a repeated request resets once')
  assert.deepEqual(code(await topup('alice', paper.id)), [409, 'ACCOUNT_CLOSED'])
  assert.deepEqual(code(await add('alice', paper.id, kr('buy', 1, 1))), [409, 'ACCOUNT_CLOSED'])
  const kept = await db.query('select count(*)::int as n from public.finance_portfolio_transactions where account_id = $1 and deleted_at is null', [paper.id])
  assert.equal(kept.rows[0].n, 1)
  assert.deepEqual((await read('alice')).real, real)
  assert.deepEqual(await read('bob'), bobs)
})

test('a database that cannot answer is an error, never an empty account', async () => {
  offline = true
  const response = await request('alice', 'GET', '/api/v1/portfolio')
  offline = false
  assert.deepEqual(code(response), [503, 'PORTFOLIO_UNAVAILABLE'])
})

test('rateForDate uses the last publication on or before the day, at most ten days back', () => {
  const history = { points: [{ observationDate: '2026-12-04', rate: 1400 }], source: { name: 'F', agency: 'E' } }
  assert.equal(rateForDate(history, '2026-12-14').fxRate, 1400)
  assert.equal(rateForDate(history, '2026-12-15'), null)
  assert.equal(rateForDate(history, '2026-12-03'), null)
  assert.equal(rateForDate(null, '2026-12-14'), null)
})
