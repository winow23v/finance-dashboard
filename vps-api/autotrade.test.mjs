// Paper auto-trading: the runner against the real migration (PGlite). The main check is parity: fed one confirmed day at a time, the
// runner's bookings equal the backtest's trades on the same bars, because both call the same rules. Privileges against non-superuser
// roles are checked by ops/supabase/test-security.py (native PostgreSQL).
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import Fastify from 'fastify'
import { createMembership } from './membership-provider.mjs'
import { createKrxCalendar } from './krx-calendar-provider.mjs'
import { backtestConfig, runBacktest, taxScheduleFor } from './backtest-engine-provider.mjs'
import { strategyTimeline } from './discovery-signals-provider.mjs'
import { afterBasisBreak, basisBreakDate, createAutoTrader, fillPrice, judge, nextSessionDay, nextSessionOpen, sameBasis, normalizeAccount, registerAutoTrading, saleTaxPercent } from './autotrade-provider.mjs'

// The test series has a bar on every calendar day, so the next session is simply the next day (the real calendar is tested below).
const nextDay = (_market, date) => new Date(Date.parse(date) + 864e5).toISOString().slice(0, 10)
const trader = options => createAutoTrader({ nextSession: nextDay, nextOpen: () => Number.MAX_SAFE_INTEGER, ...options })
const alice = '00000000-0000-4000-8000-000000000002'
const bob = '00000000-0000-4000-8000-000000000003'
let db, membership
const call = (operation, args) => membership.autotrade(operation, args)

const dateOf = i => new Date(Date.UTC(2025, 0, 1) + i * 864e5).toISOString().slice(0, 10)
// Open differs from close, so a fill at the signal close and a fill at the next open can never be confused.
const make = (closes, { volume = () => 100_000 } = {}) => closes.map((close, i) => {
  const open = close * (i % 2 ? 0.995 : 1.005)
  return { date: dateOf(i), open, high: Math.max(open, close) * 1.01, low: Math.min(open, close) * 0.99, close, volume: volume(i) }
})
// Flat, a rise that switches the uptrend on, a fall that switches it off, a second rise: several entries and exits.
// `unit` is the starting price: dollars for a US account, won for a Korean one.
const wave = (unit = 100) => [...Array(150).fill(10_000), ...Array.from({ length: 80 }, (_, i) => 10_000 + (i + 1) * 40),
  ...Array.from({ length: 60 }, (_, i) => 13_200 - (i + 1) * 60), ...Array.from({ length: 60 }, (_, i) => 9_600 + (i + 1) * 45)].map(value => value * unit / 10_000)
const spec = (extra = {}) => ({ name: 'test', market: 'US', strategies: ['uptrend'], symbols: ['AAA'], initialCash: 10_000, maxPerSymbol: 10_000, maxPositions: 3,
  stopLossPercent: null, takeProfitPercent: null, maxHoldDays: null, exitOnRelease: true, entryMode: 'new', ...extra })
const create = async (member = alice, extra) => (await call('create', { member_id: member, spec: spec(extra) })).account
const cleanup = () => db.exec('delete from public.finance_auto_accounts')
const accountOf = async id => (await call('list', { member_id: alice })).accounts.find(item => item.id === id)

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
  // The chain this migration sits on; the security-only migrations in between need a native PostgreSQL and are rehearsed by test-security.py.
  for (const file of ['202611210001_finance_members.sql', '202611210002_finance_member_service_grants.sql', '202612160001_finance_portfolio.sql',
    '202612170001_finance_challenge.sql', '202612180001_finance_challenge_session_guard.sql', '202612210001_finance_limit_orders.sql', '202612220001_finance_auto_trading.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8'))
  }
  for (const [name, id] of [['alice', alice], ['bob', bob]]) {
    await db.query('insert into auth.users(id, email) values ($1, $2)', [id, name + '@example.test'])
    await db.query('insert into public.finance_members(user_id, email, status) values ($1, $2, $3)', [id, name + '@example.test', 'approved'])
  }
  membership = createMembership({
    url: 'https://example.supabase.co', publicKey: 'sb_publishable_fixture-public', secretKey: 'sb_secret_fixture-server', adminId: alice,
    fetchImpl: async (url, request) => {
      const operation = /^\/rest\/v1\/rpc\/finance_auto_(\w+)$/.exec(url.pathname)?.[1]
      assert.ok(operation, url.pathname)
      const args = Object.entries(JSON.parse(request.body ?? '{}'))
      try {
        const result = await db.transaction(async tx => {
          await tx.exec('set local role service_role')
          return (await tx.query(`select public.finance_auto_${operation}(${args.map(([key], index) => `${key} => $${index + 1}`).join(', ')}) as result`,
            args.map(([, value]) => value !== null && typeof value === 'object' ? JSON.stringify(value) : value))).rows[0].result
        })
        return Response.json(result)
      } catch (error) { if (process.env.DBG) console.log('DBERR', operation, error.message); return Response.json({ message: error.message }, { status: 400 }) }
    },
  })
})
after(async () => { await db?.close() })

// ---------------------------------------------------------------- the rules are the backtest's

test('judge answers what the backtest loop asks on a bar, for every bar of a series', () => {
  const bars = make(wave())
  const timeline = strategyTimeline(bars)
  const account = { strategies: ['uptrend'], entryMode: 'new', exitOnRelease: true, stopLossPercent: null, takeProfitPercent: null, maxHoldDays: null }
  let entries = 0, exits = 0
  for (let i = 119; i < bars.length; i++) {
    const slice = bars.slice(0, i + 1)
    const now = timeline[i].includes('uptrend'), before = timeline[i - 1] === null ? null : timeline[i - 1].includes('uptrend')
    assert.equal(judge(account, slice, null)?.side ?? null, now && before === false ? 'buy' : null, `flat on ${bars[i].date}`)
    const held = judge(account, slice, { avgPrice: bars[i].close, entryDate: bars[i - 5].date })
    assert.equal(held?.reason ?? null, now ? null : 'release')
    entries += judge(account, slice, null) ? 1 : 0
    exits += held ? 1 : 0
  }
  assert.ok(entries > 0 && exits > 0, 'the series must trigger entries and exits, or the check proves nothing')
})

test('fill price and sale tax are the backtest rules', () => {
  const bar = { open: 100, high: 100.2, low: 99, close: 100, volume: 1 }
  assert.equal(fillPrice('buy', bar, { slipBuyPercent: 1, slipSellPercent: 1 }), 100.2) // never above the day's high
  assert.equal(fillPrice('sell', bar, { slipBuyPercent: 1, slipSellPercent: 1 }), 99) // 99, the low is not crossed
  assert.equal(fillPrice('buy', bar, { slipBuyPercent: 0, slipSellPercent: 0 }), 100)
  assert.equal(saleTaxPercent('KR', 'KOSPI', '2025-06-01'), 0.15)
  assert.equal(saleTaxPercent('KR', 'KOSPI', '2026-06-01'), 0.2)
  assert.equal(saleTaxPercent('KR', 'KOSPI', '2024-06-01'), null)
  assert.equal(saleTaxPercent('KR', 'ETF', '2026-06-01'), null)
  assert.equal(saleTaxPercent('US', null, '2026-06-01'), 0)
})

/** Feeds one stock to the runner one confirmed day at a time, as the collection would. */
async function replay(account, bars, { from = 119, board = 'KOSPI', afterEach, execBars } = {}) {
  let upTo = bars.length
  const runner = trader({ membership, clock: () => 0,
    candidates: async () => ({ status: 'available', tradingDate: bars[upTo - 1].date, partial: false, rows: [] }),
    load: async () => ({ name: 'AAA', exchange: 'XNAS', board, bars: bars.slice(0, upTo), ...(execBars !== undefined && { execBars }) }) })
  for (let i = from; i < bars.length; i++) {
    upTo = i + 1
    await runner.run()
    await afterEach?.(i)
  }
  return accountOf(account.id)
}

for (const [market, board, costs] of [['US', null, { feeBuyPercent: 0.1, feeSellPercent: 0.1, slipBuyPercent: 0.05, slipSellPercent: 0.05 }],
  ['KR', 'KOSPI', { feeBuyPercent: 0.015, feeSellPercent: 0.015 }]]) {
  test(`${market}: the runner books the same trades as the backtest on the same bars`, async () => {
    await cleanup()
    const bars = make(wave(market === 'KR' ? 10_000 : 100))
    const initialCash = market === 'KR' ? 10_000_000 : 10_000
    const symbol = market === 'KR' ? '005930' : 'AAA'
    // The backtest invests all its cash; the runner invests at most the per-symbol cap. With a cap that never binds they are the same.
    const account = await create(alice, { market, symbols: [symbol], initialCash, maxPerSymbol: initialCash * 100, ...costs })
    assert.equal(account.status, 'paused')
    assert.equal(account.mode, 'dry_run')
    await call('control', { member_id: alice, target: account.id, action: 'mode', new_mode: 'paper' })
    await call('control', { member_id: alice, target: account.id, action: 'start' })
    const done = await replay(account, bars, { board })
    const expected = runBacktest(bars, { market, strategy: 'uptrend', period: '1Y', capital: initialCash, ...costs,
      ...(market === 'KR' ? { taxSchedule: taxScheduleFor('KOSPI') } : {}) })
    assert.equal(expected.status, 'ok')
    assert.ok(expected.trades.length >= 2, 'several round trips')
    const filled = done.orders.filter(order => order.status === 'filled').reverse()
    const buys = filled.filter(order => order.side === 'buy'), sells = filled.filter(order => order.side === 'sell')
    const closed = expected.trades.filter(trade => !trade.open)
    assert.equal(sells.length, closed.length)
    expected.trades.forEach((trade, k) => {
      assert.equal(buys[k].fill_date, trade.entryDate)
      assert.ok(Math.abs(buys[k].fill_price - trade.entryPrice) < 1e-6)
      assert.equal(buys[k].fill_quantity, trade.shares)
      if (!trade.open) {
        assert.equal(sells[k].fill_date, trade.exitDate)
        assert.ok(Math.abs(sells[k].fill_price - trade.exitPrice) < 1e-6)
        assert.equal(sells[k].reason, trade.exitReason)
        assert.ok(Math.abs(sells[k].pnl - trade.pnl) < 1e-4, `${sells[k].pnl} vs ${trade.pnl}`)
      }
    })
    const equity = expected.curve.at(-1).equity
    const last = done.valuations.at(-1)
    assert.equal(last.day, bars.at(-1).date)
    assert.ok(Math.abs(last.equity - equity) < 1e-3, `${last.equity} vs ${equity}`)
    // Every fill recorded how far it was from the close the signal was judged on.
    assert.ok(filled.every(order => Number.isFinite(order.gap_percent) && order.signal_close > 0))
  })
}

test('the same passes run twice place and fill nothing twice (restart safety)', async () => {
  await cleanup()
  const bars = make(wave())
  const account = await create(alice)
  await call('control', { member_id: alice, target: account.id, action: 'mode', new_mode: 'paper' })
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  const once = await replay(account, bars)
  const orders = once.orders.length
  // A restarted process sees the last day again, several times, from two runners at once.
  let upTo = bars.length
  const pass = () => trader({ membership, candidates: async () => ({ status: 'available', tradingDate: bars.at(-1).date, partial: false, rows: [] }),
    load: async () => ({ name: 'AAA', exchange: 'XNAS', board: null, bars: bars.slice(0, upTo) }) })
  await Promise.all([pass().run(), pass().run(), pass().run()])
  await pass().run()
  const again = await accountOf(account.id)
  assert.equal(again.orders.length, orders)
  assert.equal(again.cash, once.cash)
  assert.deepEqual(again.positions, once.positions)
})

// ---------------------------------------------------------------- safety, in the database

test('a new account is paused and in verification mode; one live account per member and market', async () => {
  await cleanup()
  const account = await create()
  assert.equal(account.status, 'paused')
  assert.equal(account.mode, 'dry_run')
  assert.equal(account.cash, 10_000)
  assert.equal((await call('create', { member_id: alice, spec: spec() })).error, 'ACCOUNT_EXISTS')
  assert.ok((await call('create', { member_id: alice, spec: spec({ market: 'KR', symbols: ['005930'], initialCash: 10_000_000, maxPerSymbol: 1_000_000 }) })).account)
  assert.equal((await call('create', { member_id: alice, spec: spec({ strategies: ['nope'] }) })).error, 'INVALID_ACCOUNT')
  assert.equal((await call('create', { member_id: '00000000-0000-4000-8000-0000000000ff', spec: spec() })).error, 'MEMBER_NOT_FOUND')
  assert.equal((await call('list', { member_id: bob })).accounts.length, 0, 'another member sees nothing')
  assert.equal((await call('control', { member_id: bob, target: account.id, action: 'start' })).error, 'ACCOUNT_NOT_FOUND')
})

test('a paused account neither plans nor fills; dry run records signals but never books them', async () => {
  await cleanup()
  const account = await create()
  const plan = { exchange: 'XNAS', symbol: 'AAA', name: 'AAA', side: 'buy', reason: 'signal', signalDate: '2026-12-15', signalClose: 100, budget: 1000 }
  assert.equal((await call('plan', { target: account.id, plans: [plan] })).error, 'ACCOUNT_NOT_RUNNING')
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  assert.equal((await call('plan', { target: account.id, plans: [plan] })).placed, 1)
  const [order] = (await accountOf(account.id)).orders
  assert.equal(order.status, 'simulated')
  assert.equal((await call('fill', { target: order.id, fill: { date: '2026-12-16', price: 100 } })).error, 'ORDER_CLOSED') // a simulated order is never a booking
  assert.equal((await accountOf(account.id)).cash, 10_000)
  await assert.rejects(db.exec(`update public.finance_auto_orders set status = 'filled' where id = '${order.id}'`), /simulated order cannot be executed/)
})

test('plan limits: symbol cap, cash, holdings, daily orders and duplicates', async () => {
  await cleanup()
  const account = await create(alice, { maxPerSymbol: 4000, maxPositions: 2, maxOrdersPerDay: 3 })
  await call('control', { member_id: alice, target: account.id, action: 'mode', new_mode: 'paper' })
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  const plan = (symbol, budget, extra) => ({ exchange: 'XNAS', symbol, name: symbol, side: 'buy', reason: 'signal', signalDate: '2026-12-15', signalClose: 100, budget, ...extra })
  const answer = await call('plan', { target: account.id, plans: [plan('A', 5000), plan('B', 4000), plan('C', 4000), plan('B', 4000), plan('D', 100), plan('E', 100)] })
  assert.equal(answer.placed, 2)
  assert.deepEqual(answer.declined.map(item => item.reason), ['SYMBOL_LIMIT', 'POSITION_LIMIT', 'POSITION_LIMIT'])
  assert.equal((await call('plan', { target: account.id, plans: [plan('B', 4000)] })).placed, 0, 'the same order again is a no-op')
  assert.equal((await call('plan', { target: account.id, plans: [{ ...plan('Z', 1), side: 'sell' }] })).declined[0].reason, 'NOT_HELD')
})

test('fills never overspend, double up or oversell, and answer a repeat with the same booking', async () => {
  await cleanup()
  const account = await create(alice, { maxPerSymbol: 10_000, feeBuyPercent: 1 })
  await call('control', { member_id: alice, target: account.id, action: 'mode', new_mode: 'paper' })
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  const plan = { exchange: 'XNAS', symbol: 'AAA', name: 'AAA', side: 'buy', reason: 'signal', signalDate: '2026-12-15', signalClose: 100, budget: 10_000 }
  await call('plan', { target: account.id, plans: [plan] })
  const [order] = (await accountOf(account.id)).orders
  const filled = await call('fill', { target: order.id, fill: { date: '2026-12-16', price: 101 } })
  assert.equal(filled.order.fill_quantity, 98) // 10000 / (101 x 1.01), fee included
  assert.ok(Math.abs(filled.order.amount - 98 * 101 * 1.01) < 1e-6)
  assert.equal((await call('fill', { target: order.id, fill: { date: '2026-12-16', price: 101 } })).order.id, order.id)
  const after = await accountOf(account.id)
  assert.equal(after.positions.length, 1)
  assert.ok(Math.abs(after.cash - (10_000 - 98 * 101 * 1.01)) < 1e-6)
  assert.ok(after.cash >= 0)
  assert.equal((await call('fill', { target: order.id, fill: { date: '2026-12-15', price: 101 } })).order.status, 'filled')
  // A fill on or before the signal day, or at a bad price, is refused.
  await call('plan', { target: account.id, plans: [{ ...plan, symbol: 'BBB', signalDate: '2026-12-16', budget: 1 }] })
  const second = (await accountOf(account.id)).orders.find(item => item.symbol === 'BBB')
  assert.equal((await call('fill', { target: second.id, fill: { date: '2026-12-16', price: 101 } })).error, 'INVALID_FILL')
  assert.equal((await call('fill', { target: second.id, fill: { date: '2026-12-17', price: 0 } })).error, 'INVALID_FILL')
  assert.equal((await call('fill', { target: second.id, fill: { date: '2026-12-17', price: 500 } })).error, 'INSUFFICIENT_CASH')
  await assert.rejects(db.exec(`update public.finance_auto_accounts set cash = -1 where id = '${account.id}'`), /check constraint/)
})

test('an emergency stop cancels waiting orders and nothing fills afterwards', async () => {
  await cleanup()
  const account = await create()
  await call('control', { member_id: alice, target: account.id, action: 'mode', new_mode: 'paper' })
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  await call('plan', { target: account.id, plans: [{ exchange: 'XNAS', symbol: 'AAA', name: 'AAA', side: 'buy', reason: 'signal', signalDate: '2026-12-15', signalClose: 100, budget: 5000 }] })
  const [order] = (await accountOf(account.id)).orders
  const halted = await call('control', { member_id: alice, target: account.id, action: 'halt' })
  assert.equal(halted.account.status, 'paused')
  assert.equal(halted.account.stopReason, 'EMERGENCY_STOP')
  assert.equal(halted.account.orders[0].status, 'cancelled')
  assert.equal((await call('fill', { target: order.id, fill: { date: '2026-12-16', price: 100 } })).error, 'ORDER_CLOSED')
  assert.equal((await call('active', {})).length, 0, 'the runner no longer sees the account')
  assert.equal((await call('control', { member_id: alice, target: account.id, action: 'mode', new_mode: 'dry_run' })).account.mode, 'dry_run')
  await call('control', { member_id: alice, target: account.id, action: 'stop' })
  assert.equal((await call('control', { member_id: alice, target: account.id, action: 'start' })).error, 'ACCOUNT_STOPPED')
  await assert.rejects(db.exec(`update public.finance_auto_accounts set cash = 1 where id = '${account.id}'`), /stopped account cannot be changed/)
  assert.ok(await create(), 'a stopped account frees the slot for a new one')
})

test('a halted session drops a buy, a closed order and a valuation stay as written', async () => {
  await cleanup()
  const bars = make(wave())
  const signal = strategyTimeline(bars).findIndex((met, i) => i > 119 && met?.includes('uptrend') && !strategyTimeline(bars)[i - 1].includes('uptrend'))
  const halted = bars.map((bar, i) => i === signal + 1 ? { ...bar, volume: 0 } : bar)
  const account = await create()
  await call('control', { member_id: alice, target: account.id, action: 'mode', new_mode: 'paper' })
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  const done = await replay(account, halted.slice(0, signal + 3), { from: signal })
  const buy = done.orders.find(order => order.side === 'buy' && order.signal_date === bars[signal].date)
  assert.equal(buy.status, 'held')
  assert.equal(buy.hold_reason, 'HALTED')
  assert.equal(done.positions.length, 0)
  await assert.rejects(db.exec(`update public.finance_auto_orders set hold_reason = 'X' where id = '${buy.id}'`), /closed order cannot be changed/)
  await assert.rejects(db.exec(`update public.finance_auto_valuations set equity = 1 where account_id = '${account.id}'`), /valuation cannot be changed/)
})

test('delayed or partial data stops new orders and says why', async () => {
  await cleanup()
  const bars = make(wave())
  const account = await create()
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  const state = { status: 'stale', partial: false }
  const runner = trader({ membership, candidates: async () => ({ ...state, tradingDate: bars.at(-1).date, rows: [] }),
    load: async () => ({ name: 'AAA', exchange: 'XNAS', board: null, bars }) })
  await runner.run()
  let now = await accountOf(account.id)
  assert.equal(now.lastRun.status, 'data-delayed')
  assert.deepEqual(now.lastRun.notes, ['DATA_DELAYED'])
  assert.equal(now.orders.length, 0)
  Object.assign(state, { status: 'available', partial: true })
  await runner.run()
  now = await accountOf(account.id)
  assert.deepEqual(now.lastRun.notes, ['DATA_PARTIAL'])
  assert.ok(now.lastRun.ms >= 0 && now.lastRun.rssMb > 0, 'duration and memory are recorded')
})

test('a pass that could judge none of its candidates is not reported as fine', async () => {
  await cleanup()
  const bars = make(wave())
  const account = await create()
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  const state = { loaded: false }
  const runner = trader({ membership, candidates: async () => ({ status: 'available', partial: false, tradingDate: bars.at(-1).date, rows: [] }),
    load: async () => state.loaded ? { name: 'AAA', exchange: 'XNAS', board: null, bars } : { reason: 'unavailable' } })
  await runner.run()
  let { lastRun } = await accountOf(account.id)
  assert.deepEqual([lastRun.status, lastRun.examined, lastRun.judged, lastRun.notes], ['data-delayed', 1, 0, ['CANDIDATE_DATA_UNAVAILABLE']])
  state.loaded = true
  await runner.run()
  lastRun = (await accountOf(account.id)).lastRun
  assert.deepEqual([lastRun.status, lastRun.examined, lastRun.judged, lastRun.notes], ['ok', 1, 1, []])
})

// ---------------------------------------------------------------- settings and routes

test('account settings are validated, nothing is guessed', () => {
  const ok = normalizeAccount({ ...spec(), initialCash: 10_000, maxPerSymbol: 5_000 })
  assert.equal(ok.ok, true)
  assert.deepEqual(normalizeAccount({ ...spec(), market: 'JP' }), { ok: false, field: 'market' })
  assert.deepEqual(normalizeAccount({ ...spec(), strategies: [] }), { ok: false, field: 'strategies' })
  assert.deepEqual(normalizeAccount({ ...spec(), strategies: ['uptrend', 'uptrend'] }), { ok: false, field: 'strategies' })
  assert.deepEqual(normalizeAccount({ ...spec(), symbols: ['005930'] }), { ok: false, field: 'symbols' }) // a US account takes US tickers
  assert.deepEqual(normalizeAccount({ ...spec(), maxPerSymbol: 20_000 }), { ok: false, field: 'maxPerSymbol' })
  assert.deepEqual(normalizeAccount({ ...spec(), initialCash: 5 }), { ok: false, field: 'initialCash' })
  assert.deepEqual(normalizeAccount({ ...spec(), stopLossPercent: 80 }), { ok: false, field: 'stopLossPercent' })
  assert.deepEqual(normalizeAccount({ ...spec(), maxHoldDays: 1.5 }), { ok: false, field: 'maxHoldDays' })
  assert.deepEqual(normalizeAccount({ ...spec(), feeBuyPercent: 9 }), { ok: false, field: 'feeBuyPercent' })
  assert.deepEqual(normalizeAccount({ ...spec(), maxPositions: 0 }), { ok: false, field: 'maxPositions' })
  assert.equal(backtestConfig.limits.stop[0], 0.5)
})

async function appWith(options) {
  const app = Fastify()
  // The real server sets the verified requester and rejects non-owners before a route runs; the test sets the requester itself.
  app.addHook('onRequest', async request => { request.memberUser = { id: request.headers['x-member'] ?? alice } })
  registerAutoTrading(app, { membership, ...options })
  await app.ready()
  return app
}

test('routes: nothing starts while the deployment switch is off; pause, halt and stop always work', async () => {
  await cleanup()
  const app = await appWith({ enabled: false })
  const created = await app.inject({ method: 'POST', url: '/api/v1/autotrade/accounts', payload: spec() })
  assert.equal(created.statusCode, 200, created.body)
  const id = created.json().account.id
  const start = await app.inject({ method: 'POST', url: `/api/v1/autotrade/accounts/${id}/start` })
  assert.equal(start.statusCode, 409)
  assert.equal(start.json().code, 'AUTOTRADE_DISABLED')
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/autotrade/accounts/${id}/halt` })).statusCode, 200)
  const list = (await app.inject({ method: 'GET', url: '/api/v1/autotrade' })).json()
  assert.equal(list.enabled, false)
  assert.equal(list.accounts[0].status, 'paused')
  const bad = await app.inject({ method: 'POST', url: '/api/v1/autotrade/accounts', payload: { ...spec(), maxPerSymbol: 99_999 } })
  assert.equal(bad.statusCode, 400)
  assert.equal(bad.json().field, 'maxPerSymbol')
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/autotrade/accounts/${id}/mode`, payload: { mode: 'paper' } })).json().account.mode, 'paper')
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/autotrade/accounts/${id}/start`, headers: { 'x-member': bob } })).statusCode, 409) // disabled first
  await app.close()
  const on = await appWith({ enabled: true })
  assert.equal((await on.inject({ method: 'POST', url: `/api/v1/autotrade/accounts/${id}/start`, headers: { 'x-member': bob } })).json().code, 'ACCOUNT_NOT_FOUND')
  assert.equal((await on.inject({ method: 'POST', url: `/api/v1/autotrade/accounts/${id}/start` })).json().account.status, 'running')
  await on.close()
})

// ---------------------------------------------------------------- review findings, kept fixed

test('a stop still fires when the entry day is no longer in the history; holding days are then unknown, not exceeded', () => {
  const bars = make(wave()).slice(100)
  const account = { strategies: ['uptrend'], entryMode: 'new', exitOnRelease: false, stopLossPercent: 5, takeProfitPercent: null, maxHoldDays: 3 }
  const last = bars.at(-1)
  assert.equal(judge(account, bars, { avgPrice: last.close * 1.2, entryDate: '2020-01-01' })?.reason, 'stop')
  assert.equal(judge(account, bars, { avgPrice: last.close, entryDate: '2020-01-01' }), null, 'no price rule met and no false hold-days exit')
})

test('a Korean series is cut at its last price-basis break; a position whose price left the history basis is detected', () => {
  const bars = make(Array.from({ length: 200 }, (_, i) => i < 120 ? 100 : 200))
  assert.equal(afterBasisBreak(bars).length, 80)
  assert.equal(afterBasisBreak(make(wave())).length, wave().length)
  const entry = bars[50]
  assert.equal(sameBasis(bars, { avgPrice: entry.close, entryDate: entry.date }), true)
  assert.equal(sameBasis(bars, { avgPrice: entry.close * 2, entryDate: entry.date }), false, 'a 2:1 split halves the history, not the stored price')
  assert.equal(sameBasis(bars, { avgPrice: 1, entryDate: '2020-01-01' }), true, 'unknown entry day: nothing to compare')
})

test('a halted first session does not strand a sale: it fills on the first traded session after the signal', async () => {
  await cleanup()
  const bars = make(wave())
  const account = await create(alice, { exitOnRelease: true })
  await call('control', { member_id: alice, target: account.id, action: 'mode', new_mode: 'paper' })
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  const done = await replay(account, bars)
  const sell = done.orders.filter(order => order.side === 'sell' && order.status === 'filled').at(-1)
  assert.ok(sell, 'the wave has a completed round trip')
  const halted = bars.map(bar => bar.date === sell.fill_date ? { ...bar, volume: 0 } : bar)
  await cleanup()
  const again = await create(alice, { exitOnRelease: true })
  await call('control', { member_id: alice, target: again.id, action: 'mode', new_mode: 'paper' })
  await call('control', { member_id: alice, target: again.id, action: 'start' })
  const result = await replay(again, halted)
  const later = result.orders.find(order => order.side === 'sell' && order.signal_date === sell.signal_date)
  assert.equal(later.status, 'filled')
  assert.ok(later.fill_date > sell.fill_date, 'one traded session later')
})

test('a valuation is refused when the cash moved since the holdings were read', async () => {
  await cleanup()
  const account = await create()
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  assert.equal((await call('value', { target: account.id, valuation_day: '2026-12-15', holdings_value: 0, expected_cash: 9000 })).error, 'STALE_DAY')
  assert.equal((await call('value', { target: account.id, valuation_day: '2026-12-15', holdings_value: 0, expected_cash: 10_000 })).ok, true)
})

test('a series too short to judge the strategy never sells on "signal released"; price rules still apply', () => {
  const short = make(Array.from({ length: 60 }, () => 100))
  const account = { strategies: ['uptrend'], entryMode: 'new', exitOnRelease: true, stopLossPercent: 5, takeProfitPercent: null, maxHoldDays: null }
  const last = short.at(-1)
  assert.equal(strategyTimeline(short).at(-1), null)
  assert.equal(judge(account, short, { avgPrice: last.close, entryDate: short[0].date }), null)
  assert.equal(judge(account, short, { avgPrice: last.close * 1.2, entryDate: short[0].date })?.reason, 'stop')
})

test('a planned sale is held, not booked at the old share count, when a split rebased the history before its fill', async () => {
  await cleanup()
  const bars = make(wave())
  const reference = await create(alice, { exitOnRelease: true })
  await call('control', { member_id: alice, target: reference.id, action: 'mode', new_mode: 'paper' })
  await call('control', { member_id: alice, target: reference.id, action: 'start' })
  const sell = (await replay(reference, bars)).orders.filter(order => order.side === 'sell' && order.status === 'filled').at(-1)
  const signalIndex = bars.findIndex(bar => bar.date === sell.signal_date)
  await cleanup()
  const account = await create(alice, { exitOnRelease: true })
  await call('control', { member_id: alice, target: account.id, action: 'mode', new_mode: 'paper' })
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  const pass = (series, i) => trader({ membership, candidates: async () => ({ status: 'available', tradingDate: series[i].date, partial: false, rows: [] }),
    load: async () => ({ name: 'AAA', exchange: 'XNAS', board: null, bars: series.slice(0, i + 1) }) }).run()
  for (let i = 119; i <= signalIndex; i++) await pass(bars, i)
  const planned = (await accountOf(account.id)).orders.find(order => order.side === 'sell' && order.status === 'planned')
  assert.ok(planned, 'the sale is planned on the original basis')
  const quantity = (await accountOf(account.id)).positions[0].quantity
  // The fill day arrives on a history rebased 2:1 (what a provider returns after a split).
  const split = bars.map(bar => ({ ...bar, open: bar.open / 2, high: bar.high / 2, low: bar.low / 2, close: bar.close / 2 }))
  await pass(split, signalIndex + 1)
  const after = await accountOf(account.id)
  const held = after.orders.find(order => order.id === planned.id)
  assert.equal(held.status, 'held')
  assert.equal(held.hold_reason, 'PRICE_BASIS_CHANGED')
  assert.equal(after.positions[0].quantity, quantity, 'the holding is untouched')
  assert.ok(Math.abs(after.cash - (10_000 - after.positions[0].cost)) < 1e-6, 'no proceeds were booked')
})

test('a Korean holding entered before a basis break is not valued or sold on the new basis, even with its entry bar cut away', async () => {
  const bars = make(Array.from({ length: 200 }, (_, i) => i < 150 ? 100 : 50))
  const breakDate = basisBreakDate(bars)
  assert.equal(breakDate, bars[150].date)
  const rest = afterBasisBreak(bars)
  assert.equal(sameBasis(rest, { avgPrice: 100, entryDate: bars[100].date }, breakDate), false)
  assert.equal(sameBasis(rest, { avgPrice: 50, entryDate: bars[160].date }, breakDate), true)
  await cleanup()
  const account = await create(alice, { market: 'KR', symbols: ['005930'], initialCash: 10_000_000, maxPerSymbol: 10_000_000 })
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  await db.exec(`insert into public.finance_auto_positions (account_id, symbol, exchange, name, quantity, avg_price, cost, entry_date)
    values ('${account.id}', '005930', 'XKRX', 'x', 10, 100, 1000, '${bars[100].date}')`)
  await trader({ membership, candidates: async () => ({ status: 'available', tradingDate: bars.at(-1).date, partial: false, rows: [] }),
    load: async () => ({ name: 'x', exchange: 'XKRX', board: 'KOSPI', bars }) }).run()
  const after = await accountOf(account.id)
  assert.equal(after.valuations.length, 0, 'no valuation on the wrong basis')
  assert.ok(after.lastRun.notes.includes('PRICE_BASIS_CHANGED'))
  assert.equal(after.orders.length, 0)
})

test('a Korean holding entered before a halted gap is not valued or sold: the split across the gap cannot be seen', async () => {
  // The provider returns only the bars after the halt, so no price jump is visible; gapBefore names where the series resumes.
  const bars = make(Array.from({ length: 60 }, () => 100))
  const resume = bars[30].date
  await cleanup()
  const account = await create(alice, { market: 'KR', symbols: ['005930'], initialCash: 10_000_000, maxPerSymbol: 10_000_000 })
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  await db.exec(`insert into public.finance_auto_positions (account_id, symbol, exchange, name, quantity, avg_price, cost, entry_date)
    values ('${account.id}', '005930', 'XKRX', 'x', 10, 100, 1000, '${bars[10].date}')`)
  const run = gapBefore => trader({ membership, candidates: async () => ({ status: 'available', tradingDate: bars.at(-1).date, partial: false, rows: [] }),
    load: async () => ({ name: 'x', exchange: 'XKRX', board: 'KOSPI', bars: bars.slice(30), gapBefore }) }).run()
  await run(resume)
  const after = await accountOf(account.id)
  assert.equal(after.valuations.length, 0, 'no valuation across an unverified gap')
  assert.ok(after.lastRun.notes.includes('PRICE_BASIS_CHANGED'))
  assert.equal(after.orders.length, 0)
  // A holding entered after the series resumed is unaffected.
  await db.exec(`update public.finance_auto_positions set entry_date = '${bars[40].date}' where account_id = '${account.id}'`)
  await run(resume)
  assert.equal((await accountOf(account.id)).valuations.length, 1)
})

test('a US holding whose basis changed is not valued either', async () => {
  await cleanup()
  const bars = make(wave())
  const account = await create()
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  await db.exec(`insert into public.finance_auto_positions (account_id, symbol, exchange, name, quantity, avg_price, cost, entry_date)
    values ('${account.id}', 'AAA', 'XNAS', 'x', 100, 200, 20000, '${bars[200].date}')`)
  await trader({ membership, candidates: async () => ({ status: 'available', tradingDate: bars.at(-1).date, partial: false, rows: [] }),
    load: async () => ({ name: 'AAA', exchange: 'XNAS', board: null, bars }) }).run()
  assert.equal((await accountOf(account.id)).valuations.length, 0)
})

test('the session after a buy signal decides the buy: a halted day that left no bar drops it, and the calendar names that session', async () => {
  assert.equal(nextSessionDay('KR', '2026-12-14', createKrxCalendar()), '2026-12-15')
  assert.equal(nextSessionDay('KR', '2026-12-18', createKrxCalendar()), '2026-12-21', 'over the weekend')
  assert.equal(nextSessionDay('US', '2026-12-17', createKrxCalendar()), '2026-12-18')
  await cleanup()
  const bars = make(wave())
  const signal = strategyTimeline(bars).findIndex((met, i) => i > 119 && met?.includes('uptrend') && !strategyTimeline(bars)[i - 1].includes('uptrend'))
  const account = await create()
  await call('control', { member_id: alice, target: account.id, action: 'mode', new_mode: 'paper' })
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  // The day after the signal has no bar; the history resumes one session later.
  const gap = bars.filter((_, i) => i !== signal + 1)
  const done = await replay(account, gap, { from: gap.findIndex(bar => bar.date === bars[signal].date) })
  const buy = done.orders.find(order => order.side === 'buy' && order.signal_date === bars[signal].date)
  assert.equal(buy.status, 'held')
  assert.equal(buy.hold_reason, 'HALTED')
})

test('strategy bars may be dividend-adjusted, but a fill is booked at the real prices of its session', async () => {
  await cleanup()
  const bars = make(wave())
  const signal = strategyTimeline(bars).findIndex((met, i) => i > 119 && met?.includes('uptrend') && !strategyTimeline(bars)[i - 1].includes('uptrend'))
  const real = bars.map(bar => ({ ...bar, open: bar.open * 1.05, high: bar.high * 1.05, low: bar.low * 1.05, close: bar.close * 1.05 }))
  const account = await create()
  await call('control', { member_id: alice, target: account.id, action: 'mode', new_mode: 'paper' })
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  const done = await replay(account, bars, { from: signal, execBars: real })
  const buy = done.orders.find(order => order.side === 'buy' && order.signal_date === bars[signal].date)
  assert.equal(buy.status, 'filled')
  const session = real.find(bar => bar.date === buy.fill_date)
  const slip = { slipBuyPercent: done.slipBuyPercent ?? 0, slipSellPercent: done.slipSellPercent ?? 0 }
  assert.ok(Math.abs(buy.fill_price - fillPrice('buy', session, slip)) < 1e-6, 'booked on the real session prices')
  assert.ok(Math.abs(buy.fill_price - fillPrice('buy', bars.find(bar => bar.date === buy.fill_date), slip)) > 1, 'not on the adjusted ones')
  // Without the unadjusted bar of that session nothing is booked.
  await cleanup()
  const again = await create()
  await call('control', { member_id: alice, target: again.id, action: 'mode', new_mode: 'paper' })
  await call('control', { member_id: alice, target: again.id, action: 'start' })
  const none = await replay(again, bars, { from: signal, execBars: real.filter(bar => bar.date !== buy.fill_date) })
  assert.equal(none.orders.find(order => order.side === 'buy').status, 'planned')
})

test('the discovery cap bounds only discovery picks: all 100 named symbols are examined', async () => {
  await cleanup()
  const symbols = Array.from({ length: 100 }, (_, i) => 'S' + String(i).padStart(3, '0'))
  const account = await create(alice, { market: 'US', symbols, initialCash: 10_000, maxPerSymbol: 10_000 })
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  const bars = make(wave())
  const seen = new Set()
  await trader({ membership, candidates: async () => ({ status: 'available', tradingDate: bars.at(-1).date, partial: false, rows: [] }),
    load: async (market, symbol) => { seen.add(symbol); return { name: symbol, exchange: 'XNAS', board: null, bars } } }).run()
  assert.equal(seen.size, 100)
})

test('an entry whose execution open has already passed is not placed (an account started mid-session, a server that was down)', async () => {
  const open = nextSessionOpen('US', '2026-12-17', createKrxCalendar())
  assert.equal(new Date(open).toISOString(), '2026-12-18T14:30:00.000Z', 'the regular session opens 09:30 ET; pre-market does not count')
  assert.equal(new Date(nextSessionOpen('KR', '2026-12-14', createKrxCalendar())).toISOString(), '2026-12-15T00:00:00.000Z')
  await cleanup()
  const bars = make(wave())
  const signal = strategyTimeline(bars).findIndex((met, i) => i > 119 && met?.includes('uptrend') && !strategyTimeline(bars)[i - 1].includes('uptrend'))
  const account = await create()
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  const pass = clock => trader({ membership, clock, nextOpen: () => 1_000, candidates: async () => ({ status: 'available', tradingDate: bars[signal].date, partial: false, rows: [] }),
    load: async () => ({ name: 'AAA', exchange: 'XNAS', board: null, bars: bars.slice(0, signal + 1) }) }).run()
  await pass(() => 2_000) // the open (t = 1000) is already behind
  let now = await accountOf(account.id)
  assert.equal(now.orders.length, 0)
  assert.ok(now.lastRun.notes.includes('OPEN_ALREADY_PASSED'))
  await pass(() => 500) // the open is still ahead
  now = await accountOf(account.id)
  assert.equal(now.orders.length, 1)
})

test('the day is not valued while an earlier order could still fill on or before it', async () => {
  await cleanup()
  const bars = make(wave())
  const account = await create()
  await call('control', { member_id: alice, target: account.id, action: 'mode', new_mode: 'paper' })
  await call('control', { member_id: alice, target: account.id, action: 'start' })
  await call('plan', { target: account.id, plans: [{ exchange: 'XNAS', symbol: 'AAA', name: 'AAA', side: 'buy', reason: 'signal', signalDate: bars[200].date, signalClose: 100, budget: 5000 }] })
  const candidates = async () => ({ status: 'available', tradingDate: bars[202].date, partial: false, rows: [] })
  // The order's fill bar is not in the data yet: the history stops at its signal day.
  await trader({ membership, candidates, load: async () => ({ name: 'AAA', exchange: 'XNAS', board: null, bars: bars.slice(0, 201) }) }).run()
  const waiting = await accountOf(account.id)
  assert.equal(waiting.valuations.length, 0)
  assert.ok(waiting.lastRun.notes.includes('VALUATION_PENDING'))
  await trader({ membership, candidates, load: async () => ({ name: 'AAA', exchange: 'XNAS', board: null, bars: bars.slice(0, 203) }) }).run()
  const done = await accountOf(account.id)
  assert.equal(done.orders[0].status, 'filled')
  assert.equal(done.valuations.length, 1)
  assert.equal(done.valuations[0].equity, done.cash + done.positions[0].quantity * bars[202].close)
})
