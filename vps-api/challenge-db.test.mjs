// The real migration (PGlite): ledger integrity, ownership, immutability and settlement. Privileges against non-superuser
// roles and two-session concurrency: ops/supabase/test-security.py (native PostgreSQL).
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { createMembership } from './membership-provider.mjs'

const alice = '00000000-0000-4000-8000-000000000002'
const bob = '00000000-0000-4000-8000-000000000003'
let db, membership
const call = (operation, args) => membership.challenge(operation, args)
const inHours = hours => new Date(Date.now() + hours * 3_600_000).toISOString()
const joinArgs = (member, extra = {}) => ({ member_id: member, request: randomUUID(), weeks: 1, markets: 'KR_US', amount: 1_000_000, first_week: '2026-12-14', ends: inHours(48), ...extra })
const fillOf = (extra = {}) => ({ market: 'KR', exchange: 'XKRX', symbol: '005930', side: 'buy', quantity: 10, price: 70_000, currency: 'KRW',
  priceObservedAt: new Date().toISOString(), priceSource: 'test',
  // The window the API judged; the database checks it against its own clock.
  windowOpen: new Date(Date.now() - 3_600_000).toISOString(), windowClose: new Date(Date.now() + 3_600_000).toISOString(),
  priceNotBefore: new Date(Date.now() - 3_600_000).toISOString(), ...extra })
const usFill = (extra = {}) => fillOf({ market: 'US', exchange: 'XNAS', symbol: 'AAPL', currency: 'USD', price: 200, fxRate: 1400, fxDate: '2026-12-14', fxSource: 'ECB', ...extra })
const trade = (member, target, fill, request = randomUUID()) => call('trade', { member_id: member, target, request, fill })
const started = async (member = alice, extra) => (await call('join', joinArgs(member, extra))).challenge
const asPostgres = sql => db.exec(sql)
const cleanup = () => db.exec(`alter table public.finance_challenges disable trigger finance_challenges_settled_frozen;
  delete from public.finance_challenges; alter table public.finance_challenges enable trigger finance_challenges_settled_frozen;`)
// Test-only: moves a challenge's end into the past without waiting for it.
const endNow = id => db.exec(`alter table public.finance_challenges disable trigger finance_challenges_settled_frozen;
  update public.finance_challenges set ends_at = now() - interval '11 minutes', started_at = now() - interval '2 days' where id = '${id}';
  alter table public.finance_challenges enable trigger finance_challenges_settled_frozen;`)

before(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_app_meta_data jsonb, is_anonymous boolean not null default false);
    create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
    grant usage on schema auth to authenticated, anon;
  `)
  for (const file of ['202611210001_finance_members.sql', '202611210002_finance_member_service_grants.sql', '202612160001_finance_portfolio.sql', '202612170001_finance_challenge.sql', '202612180001_finance_challenge_session_guard.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8'))
  }
  for (const [name, id] of [['alice', alice], ['bob', bob]]) {
    await db.query('insert into auth.users(id, email) values ($1, $2)', [id, name + '@example.test'])
    await db.query('insert into public.finance_members(user_id, email, status) values ($1, $2, $3)', [id, name + '@example.test', 'approved'])
  }
  membership = createMembership({
    url: 'https://example.supabase.co', publicKey: 'sb_publishable_fixture-public', secretKey: 'sb_secret_fixture-server', adminId: alice,
    fetchImpl: async (url, request) => {
      const operation = /^\/rest\/v1\/rpc\/finance_challenge_(\w+)$/.exec(url.pathname)?.[1]
      assert.ok(operation, url.pathname)
      const args = Object.entries(JSON.parse(request.body))
      try {
        const result = await db.transaction(async tx => {
          await tx.exec('set local role service_role')
          return (await tx.query(`select public.finance_challenge_${operation}(${args.map(([key], index) => `${key} => $${index + 1}`).join(', ')}) as result`,
            args.map(([, value]) => value !== null && typeof value === 'object' ? JSON.stringify(value) : value))).rows[0].result
        })
        return Response.json(result)
      } catch (error) { return Response.json({ message: error.message }, { status: 400 }) }
    },
  })
})
after(async () => { await db?.close() })

test('one running challenge per member, repeat of a join is harmless, other members are independent', async () => {
  await cleanup()
  const args = joinArgs(alice)
  const first = await call('join', args)
  assert.equal(first.challenge.status, 'active')
  assert.equal(first.challenge.principal, 1_000_000)
  assert.equal(first.challenge.cash, 1_000_000)
  assert.equal((await call('join', args)).challenge.id, first.challenge.id) // same request: the same challenge
  assert.equal((await call('join', { ...args, amount: 5_000_000 })).error, 'REQUEST_REUSED')
  assert.equal((await call('join', joinArgs(alice))).error, 'ALREADY_RUNNING')
  assert.ok((await call('join', joinArgs(bob))).challenge)
  const mine = await call('read', { member_id: alice })
  assert.equal(mine.current.id, first.challenge.id)
  assert.equal((await call('read', { member_id: bob })).current.id !== first.challenge.id, true)
})

test('joins outside the offered choices are refused', async () => {
  await cleanup()
  for (const extra of [{ amount: 1_234_567 }, { weeks: 3 }, { markets: 'JP' }, { amount: 0 }, { ends: inHours(-1) }, { ends: inHours(24 * 60) }]) {
    const answer = await call('join', joinArgs(alice, extra))
    assert.ok(['INVALID_CHALLENGE', 'PERIOD_UNAVAILABLE'].includes(answer.error), JSON.stringify(extra) + JSON.stringify(answer))
  }
  assert.equal((await call('join', joinArgs('00000000-0000-4000-8000-0000000000ff'))).error, 'INVALID_CHALLENGE')
})

test('trades move cash exactly, in KRW for both markets, and refuse overspending and overselling', async () => {
  await cleanup()
  const { id } = await started()
  let answer = await trade(alice, id, fillOf())
  assert.equal(answer.challenge.cash, 300_000)
  assert.equal(answer.challenge.trades[0].price, 70_000)
  answer = await trade(alice, id, usFill({ quantity: 1 })) // 200 USD x 1400 = 280,000
  assert.equal(answer.challenge.cash, 20_000)
  assert.equal((await trade(alice, id, fillOf({ quantity: 1 }))).error, 'INSUFFICIENT_CASH')
  assert.equal((await trade(alice, id, fillOf({ side: 'sell', quantity: 11 }))).error, 'OVERSELL')
  assert.equal((await trade(alice, id, usFill({ side: 'sell', quantity: 2 }))).error, 'OVERSELL')
  answer = await trade(alice, id, usFill({ side: 'sell', quantity: 1, price: 210 })) // +294,000
  assert.equal(answer.challenge.cash, 314_000)
  assert.equal((await trade(alice, id, fillOf({ symbol: '000660', side: 'sell', quantity: 1 }))).error, 'OVERSELL') // never held
})

test('a fill must carry what the server decided: a fresh price, a rate for dollars, a market of the challenge', async () => {
  await cleanup()
  const { id } = await started(alice, { markets: 'US' })
  assert.equal((await trade(alice, id, fillOf())).error, 'MARKET_NOT_ALLOWED')
  assert.equal((await trade(alice, id, usFill({ priceObservedAt: inHours(-1) }))).error, 'STALE_QUOTE')
  assert.equal((await trade(alice, id, usFill({ priceObservedAt: inHours(1) }))).error, 'STALE_QUOTE')
  for (const bad of [{ fxRate: null, fxDate: null, fxSource: null }, { price: 0 }, { price: -1 }, { quantity: 0 }, { quantity: -2 }, { side: 'short' },
    { currency: 'KRW' }, { priceObservedAt: 'soon' }, { symbol: '' }]) {
    assert.equal((await trade(alice, id, usFill(bad))).error, 'INVALID_TRADE', JSON.stringify(bad))
  }
  assert.equal((await trade(alice, id, fillOf({ fxRate: 1400, fxDate: '2026-12-14', fxSource: 'x' }))).error, 'INVALID_TRADE') // a won trade has no rate
  assert.equal((await call('read', { member_id: alice })).current.cash, 1_000_000)
})

test('a request id records one trade; reusing it for another trade is refused', async () => {
  await cleanup()
  const { id } = await started()
  const request = randomUUID()
  const first = await trade(alice, id, fillOf({ quantity: 1 }), request)
  const again = await trade(alice, id, fillOf({ quantity: 1 }), request)
  assert.equal(again.challenge.trades.length, 1)
  assert.equal(again.challenge.cash, first.challenge.cash)
  assert.equal((await trade(alice, id, fillOf({ quantity: 2 }), request)).error, 'REQUEST_REUSED')
})

test('parallel buys can never spend more than the cash', async () => {
  await cleanup()
  const { id } = await started()
  const answers = await Promise.all(Array.from({ length: 12 }, () => trade(alice, id, fillOf({ quantity: 3 })))) // 210,000 each
  assert.equal(answers.filter(item => item.challenge).length, 4)
  assert.ok(answers.filter(item => item.error).every(item => item.error === 'INSUFFICIENT_CASH'))
  const state = (await call('read', { member_id: alice })).current
  assert.equal(state.cash, 160_000)
  assert.equal(state.trades.length, 4)
})

test('another member cannot read, trade in, abandon or settle against a challenge', async () => {
  await cleanup()
  const { id } = await started()
  assert.equal((await trade(bob, id, fillOf())).error, 'CHALLENGE_NOT_FOUND')
  assert.equal((await call('abandon', { member_id: bob, target: id, expected: 1 })).error, 'CHALLENGE_NOT_FOUND')
  assert.equal(await call('detail', { member_id: bob, target: id }), null)
  assert.equal((await call('read', { member_id: bob })).current, null)
})

test('after the end, trading stops by the database clock and the challenge waits for its valuation', async () => {
  await cleanup()
  const { id } = await started()
  await trade(alice, id, fillOf({ quantity: 2 }))
  await endNow(id)
  assert.equal((await trade(alice, id, fillOf({ quantity: 1 }))).error, 'CHALLENGE_ENDED')
  assert.equal((await call('abandon', { member_id: alice, target: id, expected: 1 })).error, 'CHALLENGE_ENDED')
  const read = await call('read', { member_id: alice })
  assert.equal(read.current.status, 'finalizing')
  assert.equal((await call('join', joinArgs(alice))).error, 'ALREADY_RUNNING') // still waiting for its result
  const due = await call('due', {})
  assert.equal(due.length, 1)
  assert.deepEqual(due[0].positions.map(item => [item.symbol, item.quantity]), [['005930', 2]])
  assert.equal((await call('due', { settle_after: '1 day' })).length, 0)
})

test('settlement: a result is computed from the ledger, only with full valuation, and then never changes', async () => {
  await cleanup()
  const { id } = await started()
  await trade(alice, id, fillOf({ quantity: 5 })) // 350,000 -> cash 650,000
  await trade(alice, id, usFill({ quantity: 1 })) // 280,000 -> cash 370,000
  assert.equal((await call('settle', { target: id, valuation: { prices: [] } })).error, 'NOT_ENDED')
  await endNow(id)
  const prices = [{ market: 'KR', exchange: 'XKRX', symbol: '005930', currency: 'KRW', price: 72_000, tradingDate: '2026-12-18', source: 'test close', basis: 'close' },
    { market: 'US', exchange: 'XNAS', symbol: 'AAPL', currency: 'USD', price: 210, tradingDate: '2026-12-18', source: 'test close', basis: 'close' }]
  assert.equal((await call('settle', { target: id, valuation: { prices: prices.slice(0, 1) } })).error, 'VALUATION_INCOMPLETE')
  assert.equal((await call('settle', { target: id, valuation: { prices } })).error, 'VALUATION_INCOMPLETE') // dollars need a rate
  assert.equal((await call('settle', { target: id, valuation: { prices: [{ ...prices[0], price: 0 }, prices[1]], fx: { rate: 1450, date: '2026-12-18', source: 'ECB' } } })).error, 'VALUATION_INCOMPLETE')
  assert.equal((await call('read', { member_id: alice })).current.status, 'finalizing')
  const done = await call('settle', { target: id, valuation: { prices, fx: { rate: 1450, date: '2026-12-18', source: 'ECB' } } })
  const result = done.challenge
  assert.equal(result.status, 'completed')
  assert.equal(result.finalStockValue, 5 * 72_000 + 210 * 1450) // 360,000 + 304,500
  assert.equal(result.finalTotal, 370_000 + 664_500)
  assert.equal(result.pnl, 34_500)
  assert.equal(result.returnPercent, 3.45)
  assert.equal(result.tradeCount, 2)
  assert.equal(result.result.positions[0].tradingDate, '2026-12-18')
  // A second settlement, even with other prices, returns the stored result.
  const again = await call('settle', { target: id, valuation: { prices: prices.map(item => ({ ...item, price: 1 })), fx: { rate: 1, date: '2026-12-18', source: 'x' } } })
  assert.deepEqual(again.challenge.result, result.result)
  assert.equal(again.challenge.finalTotal, result.finalTotal)
  assert.equal((await call('due', {})).length, 0)
  // Settled: the history holds it, the member can start the next one, and no later write changes it.
  const read = await call('read', { member_id: alice })
  assert.equal(read.current, null)
  assert.equal(read.history[0].id, id)
  assert.equal(read.history[0].trades.length, 0)
  assert.equal((await call('detail', { member_id: alice, target: id })).trades.length, 2)
  assert.ok((await call('join', joinArgs(alice))).challenge)
  await assert.rejects(() => db.exec(`update public.finance_challenges set cash = 1, final_total = 1 where id = '${id}'`), /settled challenge/)
  await assert.rejects(() => db.exec(`update public.finance_challenges set principal = 300000 where id = '${id}'`), /cannot be changed/)
})

test('abandon: trading stops at once, the records stay, the result is valued from the ledger', async () => {
  await cleanup()
  const { id, revision } = await started()
  await trade(alice, id, fillOf({ quantity: 4 })) // cash 720,000
  assert.equal((await call('abandon', { member_id: alice, target: id, expected: revision })).error, 'REVISION_CONFLICT') // stale view
  const current = (await call('read', { member_id: alice })).current
  const abandoned = await call('abandon', { member_id: alice, target: id, expected: current.revision })
  assert.equal(abandoned.challenge.status, 'abandoned')
  assert.equal((await call('abandon', { member_id: alice, target: id, expected: 1 })).challenge.status, 'abandoned') // repeat
  assert.equal((await trade(alice, id, fillOf({ quantity: 1 }))).error, 'CHALLENGE_ABANDONED')
  assert.equal((await call('detail', { member_id: alice, target: id })).trades.length, 1)
  const due = await call('due', {})
  assert.equal(due[0].id, id)
  assert.equal(due[0].valueAt, abandoned.challenge.abandonedAt)
  const price = { market: 'KR', exchange: 'XKRX', symbol: '005930', currency: 'KRW', price: 65_000, tradingDate: '2026-12-15', source: 'test', basis: 'quote', observedAt: new Date().toISOString() }
  const done = (await call('settle', { target: id, valuation: { prices: [price] } })).challenge
  assert.equal(done.status, 'abandoned')
  assert.equal(done.finalTotal, 720_000 + 4 * 65_000)
  assert.equal(done.pnl, -20_000)
  assert.equal((await call('due', {})).length, 0)
  assert.ok((await call('join', joinArgs(alice))).challenge) // another challenge can start; the old record is kept
  assert.equal((await call('read', { member_id: alice })).history.length, 1)
})

test('trades cannot be changed or removed, and no client role can touch the tables', async () => {
  await cleanup()
  const { id } = await started()
  await trade(alice, id, fillOf({ quantity: 1 }))
  await assert.rejects(() => db.exec(`update public.finance_challenge_trades set price = 1`), /cannot be changed/)
  for (const role of ['anon', 'authenticated', 'service_role']) {
    await assert.rejects(() => db.exec(`set role ${role}; delete from public.finance_challenge_trades;`).finally(() => db.exec('reset role')), /permission denied/, role)
    await assert.rejects(() => db.exec(`set role ${role}; update public.finance_challenge_trades set price = 1;`).finally(() => db.exec('reset role')), /permission denied|cannot be changed/, role)
  }
  for (const role of ['anon', 'authenticated']) {
    for (const table of ['finance_challenges', 'finance_challenge_trades']) {
      await assert.rejects(() => db.exec(`set role ${role}; select * from public.${table};`).finally(() => db.exec('reset role')), /permission denied/, role + table)
    }
    await assert.rejects(() => db.exec(`set role ${role}; select public.finance_challenge_read('${alice}');`).finally(() => db.exec('reset role')), /permission denied/, role)
  }
  const policies = (await db.query(`select tablename, roles::text, permissive from pg_policies where tablename like 'finance_challenge%' order by 1`)).rows
  assert.equal(policies.length, 2)
  assert.ok(policies.every(row => row.permissive === 'RESTRICTIVE' && /anon/.test(row.roles) && /authenticated/.test(row.roles)))
  const rls = (await db.query(`select relname, relrowsecurity from pg_class where relname in ('finance_challenges','finance_challenge_trades')`)).rows
  assert.ok(rls.every(row => row.relrowsecurity))
})

test('the earlier portfolio ledgers are untouched by challenge activity', async () => {
  await cleanup()
  const before = (await db.query(`select (select count(*) from public.finance_portfolio_accounts) a, (select count(*) from public.finance_portfolio_transactions) t, (select count(*) from public.finance_portfolio_cash_ledger) c`)).rows[0]
  const { id } = await started()
  await trade(alice, id, fillOf({ quantity: 1 }))
  const after = (await db.query(`select (select count(*) from public.finance_portfolio_accounts) a, (select count(*) from public.finance_portfolio_transactions) t, (select count(*) from public.finance_portfolio_cash_ledger) c`)).rows[0]
  assert.deepEqual(after, before)
})

test('the sweep list rotates: the one tried longest ago goes first, so none can starve the rest', async () => {
  await cleanup()
  const ids = []
  for (const member of [alice, bob]) { const c = await started(member); ids.push(c.id); await endNow(c.id) }
  assert.equal((await call('due', {})).length, 2) // both listed and marked as tried
  const tried = (await db.query('select settle_tried_at from public.finance_challenges')).rows
  assert.ok(tried.every(row => row.settle_tried_at), 'every listed challenge is stamped, so the next sweep starts with the ones not tried yet')
})

test('a trade stamps its own execution time and keeps the price observation separate', async () => {
  await cleanup()
  const { id } = await started()
  const answer = await trade(alice, id, fillOf({ quantity: 1, priceObservedAt: new Date(Date.now() - 30_000).toISOString() }))
  const row = answer.challenge.trades[0]
  assert.ok(Date.parse(row.executedAt) - Date.parse(row.priceObservedAt) >= 29_000)
  assert.ok(Math.abs(Date.parse(row.executedAt) - Date.now()) < 5000)
})

// ---- v3.20.3 session guard (202612180001) ----
const cashOf = async id => (await call('detail', { member_id: alice, target: id })).cash
const tradeCount = async id => (await call('detail', { member_id: alice, target: id })).trades.length

test('a fill without the server\'s window, or with an impossible one, is refused and changes nothing', async () => {
  await cleanup()
  const { id } = await started()
  const before = await cashOf(id)
  for (const missing of ['windowOpen', 'windowClose', 'priceNotBefore']) {
    assert.equal((await trade(alice, id, fillOf({ [missing]: undefined }))).error, 'INVALID_TRADE', missing)
  }
  assert.equal((await trade(alice, id, fillOf({ windowClose: inHours(-2) }))).error, 'INVALID_TRADE') // closes before it opens
  assert.equal((await trade(alice, id, fillOf({ windowOpen: inHours(-20) }))).error, 'INVALID_TRADE') // longer than any session
  assert.equal((await trade(alice, id, fillOf({ priceNotBefore: inHours(-3) }))).error, 'INVALID_TRADE') // earlier than the window itself
  assert.equal(await cashOf(id), before)
  assert.equal(await tradeCount(id), 0)
})

test('a session that has ended, or not begun, is MARKET_CLOSED; cash and holdings stay as they were', async () => {
  await cleanup()
  const { id } = await started()
  assert.ok((await trade(alice, id, fillOf({ quantity: 1 }))).challenge)
  const cash = await cashOf(id), trades = await tradeCount(id)
  assert.equal((await trade(alice, id, fillOf({ windowOpen: inHours(-2), windowClose: new Date(Date.now() - 1000).toISOString(), priceNotBefore: inHours(-2) }))).error, 'MARKET_CLOSED')
  assert.equal((await trade(alice, id, fillOf({ windowOpen: new Date(Date.now() + 60_000).toISOString(), windowClose: inHours(2), priceNotBefore: inHours(1) }))).error, 'MARKET_CLOSED')
  assert.equal((await trade(alice, id, fillOf({ side: 'sell', quantity: 1, windowClose: new Date(Date.now() - 1).toISOString(), windowOpen: inHours(-1), priceNotBefore: inHours(-1) }))).error, 'MARKET_CLOSED')
  assert.equal(await cashOf(id), cash)
  assert.equal(await tradeCount(id), trades)
})

test('the window is cut off by the challenge end; the quote must be 120 s old at most and inside the window', async () => {
  await cleanup()
  const ended = (await started()).id
  await endNow(ended)
  assert.equal((await trade(alice, ended, fillOf())).error, 'CHALLENGE_ENDED') // the end check stays first, with a window still open
  await cleanup()
  const running = (await started()).id
  const secondsAgo = seconds => new Date(Date.now() - seconds * 1000).toISOString()
  assert.equal((await trade(alice, running, fillOf({ priceObservedAt: secondsAgo(121) }))).error, 'STALE_QUOTE')
  assert.equal((await trade(alice, running, fillOf({ priceObservedAt: secondsAgo(150) }))).error, 'STALE_QUOTE') // used to pass the 5-minute rule
  // a fresh print from BEFORE the window's price floor is not this session's price
  assert.equal((await trade(alice, running, fillOf({ priceObservedAt: secondsAgo(30), priceNotBefore: new Date(Date.now() - 5000).toISOString() }))).error, 'STALE_QUOTE')
  assert.ok((await trade(alice, running, fillOf({ quantity: 1, priceObservedAt: secondsAgo(100) }))).challenge)
})

test('a request that waited for the row lock is judged at the moment it gets the lock', async () => {
  await cleanup()
  const { id } = await started()
  // The window closes 1.5 s from now; the trade is accepted before, refused after, from the same payload shape.
  const soon = () => ({ windowClose: new Date(Date.now() + 1500).toISOString() })
  assert.ok((await trade(alice, id, fillOf({ quantity: 1, ...soon() }))).challenge)
  const closing = fillOf({ quantity: 1, ...soon() })
  await new Promise(resolve => setTimeout(resolve, 1700))
  const cash = await cashOf(id)
  assert.equal((await trade(alice, id, closing)).error, 'MARKET_CLOSED')
  assert.equal(await cashOf(id), cash)
})

test('a repeat of an accepted request stays idempotent even after its window has closed', async () => {
  await cleanup()
  const { id } = await started()
  const request = randomUUID()
  const first = await trade(alice, id, fillOf({ quantity: 2, windowClose: new Date(Date.now() + 1200).toISOString() }), request)
  assert.ok(first.challenge)
  await new Promise(resolve => setTimeout(resolve, 1500))
  const again = await trade(alice, id, fillOf({ quantity: 2, windowClose: new Date(Date.now() + 1200).toISOString() }), request)
  assert.equal(again.tradeId, first.tradeId)
  assert.equal(await tradeCount(id), 1)
})

test('positions carry the time of the latest buy, for the settlement price rule', async () => {
  await cleanup()
  const { id } = await started()
  assert.ok((await trade(alice, id, fillOf({ quantity: 2 }))).challenge)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok((await trade(alice, id, fillOf({ quantity: 1 }))).challenge)
  assert.ok((await trade(alice, id, fillOf({ side: 'sell', quantity: 1 }))).challenge)
  const [position] = JSON.parse(JSON.stringify((await db.query('select public.finance_challenge_positions($1) as p', [id])).rows[0].p))
  const last = (await db.query("select max(executed_at) as t from public.finance_challenge_trades where challenge_id = $1 and side = 'buy'", [id])).rows[0].t
  assert.equal(position.quantity, 2)
  assert.equal(Date.parse(position.lastBuyAt), new Date(last).getTime())
})
