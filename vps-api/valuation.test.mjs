// The real migration (PGlite) with the membership provider, the route and the daily job. Only Supabase's HTTP front is
// stood in for. Privileges against non-superuser roles: ops/supabase/test-security.py (native PostgreSQL).
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { createMembership } from './membership-provider.mjs'
import { buildApp } from './server.mjs'
import { createUsMarketProvider } from './us-market-provider.mjs'
import { createValuationJob, daysToValue, latestValuationDay, ledgerAt, valueDay } from './valuation-provider.mjs'

const alice = '00000000-0000-4000-8000-000000000002'
const bob = '00000000-0000-4000-8000-000000000003'
const users = { alice, bob }
const auth = token => ({ authorization: 'Bearer ' + token + '.' + Buffer.from(JSON.stringify({
  sub: users[token], iss: 'https://example.supabase.co/auth/v1', aud: 'authenticated', role: 'authenticated',
  exp: Math.floor(Date.now() / 1000) + 600,
})).toString('base64url') + '.signature' })

const buy = (date, quantity, price) => ({ market: 'KR', exchange: 'XKRX', symbol: '005930', side: 'buy', date, quantity, price, fee: 0, tax: 0 })
const paper = (trades, cash, saved = []) => ({ kind: 'paper', trades, cash, saved })
const kr = close => ({ status: 'ready', prices: new Map([['005930', { close, date: '2026-12-14' }]]) })

test('a top-up is a flow, a buy moves cash into stock, and the total is both', () => {
  const account = paper([buy('2026-12-14', 10, 60_000)], [{ date: '2026-12-11', amount: 1_000_000 }])
  const row = valueDay(ledgerAt(account, '2026-12-14'), '2026-12-14', { kr: kr(66_000) })
  assert.deepEqual([row.status, row.total, row.stockValue, row.cash, row.netFlow, row.unrealized], ['complete', 1_060_000, 660_000, 400_000, 1_000_000, 60_000])
  const before = valueDay(ledgerAt(account, '2026-12-11'), '2026-12-11', {})
  assert.deepEqual([before.status, before.total, before.netFlow], ['complete', 1_000_000, 1_000_000])
})

test('the real account counts buys as money in and sells as money out', () => {
  const account = { kind: 'real', cash: [], trades: [buy('2026-12-10', 10, 60_000), { ...buy('2026-12-14', 4, 70_000), side: 'sell' }] }
  const row = valueDay(ledgerAt(account, '2026-12-14'), '2026-12-14', { kr: kr(70_000) })
  assert.deepEqual([row.total, row.cash, row.netFlow, row.realized, row.unrealized], [420_000, null, 320_000, 40_000, 60_000])
})

test('a challenge trade after midnight belongs to the previous valuation day', () => {
  const account = { kind: 'challenge', principal: 1_000_000, cash: [],
    trades: [{ market: 'US', exchange: 'US', symbol: 'AAPL', side: 'buy', quantity: 1, amountKrw: 300_000, executedAt: '2026-12-14T16:30:00Z' }] }
  assert.equal(ledgerAt(account, '2026-12-13').holdings.length, 0)
  const us = { status: 'ready', prices: new Map([['AAPL', { close: 250, date: '2026-12-14' }]]) }
  const row = valueDay(ledgerAt(account, '2026-12-14'), '2026-12-14', { us, fx: { fxRate: 1400, fxDate: '2026-12-14' } })
  assert.deepEqual([row.status, row.total, row.cash, row.netFlow, row.fxRate], ['complete', 1_050_000, 700_000, 1_000_000, 1400])
})

test('missing inputs leave the day pending or partial, never a guessed total', () => {
  const account = paper([buy('2026-12-14', 10, 60_000)], [{ date: '2026-12-11', amount: 1_000_000 }])
  const ledger = ledgerAt(account, '2026-12-14')
  assert.deepEqual(pick(valueDay(ledger, '2026-12-14', { kr: { status: 'pending', prices: new Map() } })), ['pending', 'KR_CLOSE_PENDING', null])
  assert.deepEqual(pick(valueDay(ledger, '2026-12-14', { kr: { status: 'ready', prices: new Map() } })), ['partial', 'PRICE_UNAVAILABLE', null])
  const usd = { kind: 'real', cash: [], trades: [{ market: 'US', exchange: 'US', symbol: 'AAPL', side: 'buy', date: '2026-12-10', quantity: 1, price: 200 }] }
  assert.deepEqual(pick(valueDay(ledgerAt(usd, '2026-12-14'), '2026-12-14', {})), ['partial', 'FX_NOT_RECORDED', null])
  usd.trades[0].fxRate = 1400
  const us = { status: 'ready', prices: new Map([['AAPL', { close: 250, date: '2026-12-14' }]]) }
  assert.deepEqual(pick(valueDay(ledgerAt(usd, '2026-12-14'), '2026-12-14', { us, fx: null })), ['pending', 'FX_PENDING', null])
  function pick(row) { return [row.status, row.reason, row.total] }
})

test('a day opens at 08:00 KST of the next day and weekends are skipped', () => {
  assert.equal(latestValuationDay(Date.parse('2026-12-15T22:59:00Z')), '2026-12-14') // Wed 07:59 KST
  assert.equal(latestValuationDay(Date.parse('2026-12-15T23:00:00Z')), '2026-12-15') // Wed 08:00 KST
  assert.equal(latestValuationDay(Date.parse('2026-12-20T23:30:00Z')), '2026-12-18') // Mon 08:30 KST → Friday
})

test('which days are calculated: none before recording began, gaps in the window, and edited days of any age', () => {
  const account = paper([buy('2026-12-01', 1, 60_000)], [{ date: '2026-11-02', amount: 1_000_000 }])
  assert.deepEqual(daysToValue(account, '2026-12-16'), ['2026-12-16'])
  const saved = date => ({ date, status: 'complete', reason: null, hash: ledgerAt(account, date).hash })
  account.saved = [saved('2026-11-20'), saved('2026-12-11'), { ...saved('2026-12-14'), status: 'pending', reason: 'KR_CLOSE_PENDING' }]
  const due = daysToValue(account, '2026-12-16')
  assert.ok(!due.includes('2026-12-11') && due.includes('2026-12-14') && due.includes('2026-12-15') && due.includes('2026-12-16'))
  assert.ok(!due.includes('2026-11-20') && !due.includes('2026-11-19'))
  account.trades = [buy('2026-11-18', 1, 50_000), ...account.trades]
  assert.ok(daysToValue(account, '2026-12-16').includes('2026-11-20'))
})

test('a challenge is not valued after it ended', () => {
  const account = { kind: 'challenge', principal: 1_000_000, cash: [], trades: [], saved: [],
    startedAt: '2026-12-07T01:00:00Z', endsAt: '2026-12-11T21:00:00Z' } // Saturday 06:00 KST
  assert.deepEqual(daysToValue(account, '2026-12-16'), ['2026-12-11'])
  account.saved = [{ date: '2026-12-11', status: 'complete', reason: null, hash: ledgerAt(account, '2026-12-11').hash }]
  assert.deepEqual(daysToValue(account, '2026-12-16'), [])
})

test('US closes wait for the index to pass the day and for the symbol to be collected', async t => {
  const root = await mkdtemp(join(tmpdir(), 'us-closes-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'indices')); await mkdir(join(root, 'stocks'))
  const record = (symbol, closes, next = '2026-12-16T21:00:00Z') => {
    const raw = closes.map(([tradingDate, close]) => ({ tradingDate, open: close, high: close, low: close, close, volume: 1 }))
    return JSON.stringify({ version: 1, symbol, snapshot: { raw, adjusted: raw, tradingDate: raw.at(-1).tradingDate,
      observedAt: '2026-12-15T21:00:00Z', collectedAt: '2026-12-15T22:00:00Z', nextSessionClose: next } })
  }
  await writeFile(join(root, 'indices', '^GSPC.json'), record('^GSPC', [['2026-12-14', 6800], ['2026-12-15', 6810]]))
  await writeFile(join(root, 'stocks', 'AAPL.json'), record('AAPL', [['2026-12-14', 250], ['2026-12-15', 255]]))
  await writeFile(join(root, 'stocks', 'MSFT.json'), record('MSFT', [['2026-12-14', 500]]))
  const us = createUsMarketProvider({ root })
  assert.deepEqual((await us.closesOn('2026-12-15', ['AAPL'])).prices.get('AAPL'), { close: 255, date: '2026-12-15' })
  assert.equal((await us.closesOn('2026-12-16', ['AAPL'])).status, 'pending')
  assert.equal((await us.closesOn('2026-12-15', ['AAPL', 'MSFT'])).status, 'pending')
})

let db, app, membership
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
  for (const file of ['202611210001_finance_members.sql', '202611210002_finance_member_service_grants.sql', '202612160001_finance_portfolio.sql',
    '202612170001_finance_challenge.sql', '202612180001_finance_challenge_session_guard.sql', '202612200001_finance_account_valuations.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8'))
  }
  for (const [name, id] of Object.entries(users)) {
    await db.query('insert into auth.users(id, email) values ($1, $2)', [id, name + '@example.test'])
    await db.query('insert into public.finance_members(user_id, email, status) values ($1, $2, $3)', [id, name + '@example.test', 'pending'])
    await db.query("update public.finance_members set status = 'approved' where user_id = $1", [id])
  }
  membership = createMembership({
    url: 'https://example.supabase.co', publicKey: 'sb_publishable_fixture-public', secretKey: 'sb_secret_fixture-server', adminId: alice,
    fetchImpl: async (url, request) => {
      if (url.pathname === '/auth/v1/user') {
        const name = request.headers.Authorization.split(' ')[1].split('.')[0]
        return Response.json({ id: users[name], email: name + '@example.test', email_confirmed_at: '2026-01-01', app_metadata: { provider: 'google' } })
      }
      if (url.pathname === '/rest/v1/finance_members') {
        return Response.json([{ user_id: url.searchParams.get('user_id').slice(3), email: 'x@example.test', status: 'approved' }])
      }
      const operation = /^\/rest\/v1\/rpc\/finance_valuation_(targets|save|read)$/.exec(url.pathname)?.[1]
      assert.ok(operation, url.pathname)
      const args = Object.entries(JSON.parse(request.body))
      try {
        const result = await db.transaction(async tx => {
          await tx.exec('set local role service_role')
          return (await tx.query(`select public.finance_valuation_${operation}(${args.map(([key], index) => `${key} => $${index + 1}`).join(', ')}) as result`,
            args.map(([, value]) => value !== null && typeof value === 'object' ? JSON.stringify(value) : value))).rows[0].result
        })
        return Response.json(result)
      } catch (error) {
        return Response.json({ message: error.message }, { status: 400 })
      }
    },
  })
  app = await buildApp({ logger: false, membership, ownerOnly: false, fx: {}, dart: async () => ({}) })
})
after(async () => { await app?.close(); await db?.close() })

async function seed(user, kind, amount) {
  const { rows: [{ id }] } = await db.query('insert into public.finance_portfolio_accounts (user_id, kind) values ($1, $2) returning id', [user, kind])
  if (amount) await db.query("insert into public.finance_portfolio_cash_ledger (account_id, request_id, kind, amount, value_date) values ($1, $2, 'initial_topup', $3, '2026-12-01')", [id, randomUUID(), amount])
  return id
}
const read = (token, query) => app.inject({ url: '/api/v1/performance/valuations?' + query, headers: auth(token) })

test('the job records each account once per day, retries a pending day and keeps members apart', async () => {
  const mine = await seed(alice, 'paper', 1_000_000)
  await seed(bob, 'paper', 500_000)
  await db.query(`insert into public.finance_portfolio_transactions (account_id, request_id, market, exchange, symbol, side, trade_date, quantity, price, currency)
    values ($1, $2, 'KR', 'XKRX', '005930', 'buy', '2026-12-10', 10, 60000, 'KRW')`, [mine, randomUUID()])
  let collected = false
  const krx = { closesOn: async () => collected ? kr(66_000) : { status: 'pending', prices: new Map() } }
  const job = createValuationJob({ membership, krx, clock: () => Date.parse('2026-12-15T00:00:00Z'), rateHistory: async () => null })
  assert.equal((await job.run()).saved, 2)
  assert.deepEqual((await read('alice', 'kind=paper')).json().rows.map(row => [row.date, row.status, row.total]), [['2026-12-14', 'pending', null]])
  assert.equal((await job.run()).saved, 0, 'still waiting for the same reason: nothing is written')
  collected = true
  assert.equal((await job.run()).saved, 1)
  assert.deepEqual((await read('alice', 'kind=paper')).json().rows.map(row => [row.date, row.status, row.total, row.netFlow]), [['2026-12-14', 'complete', 1_060_000, 1_000_000]])
  assert.equal((await job.run()).saved, 0, 'a completed day is not written again')
  assert.equal((await db.query('select count(*)::int as n from public.finance_account_valuations')).rows[0].n, 2)
  assert.deepEqual((await read('bob', 'kind=paper')).json().rows.map(row => row.total), [500_000])
  assert.deepEqual((await read('bob', 'kind=real')).json().rows, [])
})

test('an edited past trade recalculates its day; a stale revision is refused', async () => {
  const { rows: [{ id }] } = await db.query("select id from public.finance_portfolio_accounts where user_id = $1 and kind = 'paper'", [alice])
  await db.query('update public.finance_portfolio_transactions set quantity = 5 where account_id = $1', [id])
  await db.query('update public.finance_portfolio_accounts set revision = revision + 1 where id = $1', [id])
  const stale = await membership.valuation('save', { member_id: alice, kind: 'paper', target: id, expected: 1, entries: [] })
  assert.equal(stale.error, 'REVISION_CONFLICT')
  const job = createValuationJob({ membership, krx: { closesOn: async () => kr(66_000) }, clock: () => Date.parse('2026-12-15T00:00:00Z'), rateHistory: async () => null })
  assert.equal((await job.run()).saved, 1)
  assert.deepEqual((await read('alice', 'kind=paper')).json().rows.map(row => [row.date, row.total, row.cash]), [['2026-12-14', 1_030_000, 700_000]])
})

test('another member\'s account or challenge cannot be written to or read', async () => {
  const { rows: [{ id }] } = await db.query("select id from public.finance_portfolio_accounts where user_id = $1 and kind = 'paper'", [alice])
  const foreign = await membership.valuation('save', { member_id: bob, kind: 'paper', target: id, expected: 2, entries: [] })
  assert.equal(foreign.error, 'ACCOUNT_NOT_FOUND')
  const { rows: [challenge] } = await db.query(`insert into public.finance_challenges (user_id, request_id, weeks, markets, principal, cash, first_week, ends_at)
    values ($1, $2, 1, 'KR', 1000000, 1000000, '2026-12-14', now() + interval '2 days') returning id`, [alice, randomUUID()])
  assert.equal((await read('bob', 'kind=challenge&id=' + challenge.id)).statusCode, 404)
  assert.equal((await read('alice', 'kind=challenge&id=' + challenge.id)).statusCode, 200)
  assert.equal((await read('alice', 'kind=challenge')).statusCode, 400)
  assert.equal((await app.inject({ url: '/api/v1/performance/valuations?kind=paper' })).statusCode, 401)
})

test('accounts that never resolve do not keep later accounts from being valued', async () => {
  const accounts = Array.from({ length: 401 }, (_, i) => ({ ...paper([buy('2026-12-10', 1, 1000)], []), userId: alice,
    accountId: String(i).padStart(4, '0'), revision: 1 }))
  const reached = new Set()
  const membership = { valuation: async (operation, args) => {
    if (operation === 'targets') return accounts.filter(a => args.after_id === null || a.accountId > args.after_id).slice(0, 50)
    reached.add(args.target)
    return { saved: args.entries.length }
  } }
  const job = createValuationJob({ membership, krx: { closesOn: async () => ({ status: 'pending' }) }, clock: () => Date.parse('2026-12-15T00:00:00Z'), rateHistory: async () => null })
  await job.run()
  assert.equal(reached.has('0400'), false)
  await job.run()
  assert.equal(reached.has('0400'), true)
})

test('the fingerprint of a day changes with entries up to that day and with nothing later', () => {
  const before = paper([buy('2026-12-10', 1, 1000)], [{ date: '2026-12-09', amount: 5000 }])
  const later = paper([...before.trades, buy('2026-12-14', 1, 1000)], before.cash)
  const edited = paper([buy('2026-12-10', 2, 1000)], before.cash)
  assert.equal(ledgerAt(later, '2026-12-11').hash, ledgerAt(before, '2026-12-11').hash)
  assert.notEqual(ledgerAt(later, '2026-12-14').hash, ledgerAt(before, '2026-12-14').hash)
  assert.notEqual(ledgerAt(edited, '2026-12-11').hash, ledgerAt(before, '2026-12-11').hash)
})

test('unchanged pending accounts, which save nothing, do not keep a later account waiting', async () => {
  const waiting = paper([buy('2026-12-10', 1, 1000)], [])
  const saved = [{ date: '2026-12-14', status: 'pending', reason: 'KR_CLOSE_PENDING', hash: ledgerAt(waiting, '2026-12-14').hash }]
  const accounts = Array.from({ length: 401 }, (_, i) => ({ ...waiting, saved: i < 400 ? saved : [], userId: alice,
    accountId: String(i).padStart(4, '0'), revision: 1 }))
  const reached = []
  const membership = { valuation: async (operation, args) => {
    if (operation === 'targets') return accounts.filter(a => args.after_id === null || a.accountId > args.after_id).slice(0, 50)
    reached.push(args.target)
    return { saved: args.entries.length }
  } }
  const job = createValuationJob({ membership, krx: { closesOn: async () => ({ status: 'pending' }) }, clock: () => Date.parse('2026-12-15T00:00:00Z'), rateHistory: async () => null })
  await job.run()
  assert.deepEqual(reached, [])
  await job.run()
  assert.deepEqual(reached, ['0400'])
})

test('only an owner account is priced from Toss when the shared collection has no bar; others stay unpriced', async () => {
  const target = userId => ({ userId, accountId: 'acc-' + userId, kind: 'paper', revision: 1, saved: [], cash: [{ date: '2026-12-11', amount: 1_000_000 }],
    trades: [{ market: 'US', exchange: 'XNAS', symbol: 'NEWCO', side: 'buy', date: '2026-12-11', quantity: 2, price: 100, fee: 0, tax: 0, fxRate: 1400 }] })
  const saves = []
  const stub = admin => ({ isAdmin: id => id === admin,
    valuation: async (operation, args) => {
      if (operation === 'targets') return args.after_id ? [] : [target('owner'), target('member')]
      saves.push(args)
      return { saved: args.entries.length }
    } })
  const asked = []
  const run = () => createValuationJob({ membership: stub('owner'), clock: () => Date.parse('2026-12-15T00:00:00Z'),
    memberUs: { closesOn: async () => ({ status: 'ready', session: '2026-12-14', prices: new Map() }) },
    rateHistory: async () => ({ source: { name: 'test' }, points: [{ observationDate: '2026-12-14', rate: 1400 }] }),
    ownerClose: async (symbol, session) => { asked.push([symbol, session]); return symbol === 'NEWCO' ? 120 : null } }).run()
  await run()
  const rowOf = userId => saves.find(call => call.member_id === userId)?.entries.at(-1)
  assert.deepEqual(asked, [['NEWCO', '2026-12-14']], 'Toss is asked once, for the owner, for the session day')
  assert.equal(rowOf('member')?.status, 'partial')
  assert.equal(rowOf('member')?.reason, 'PRICE_UNAVAILABLE')
  assert.deepEqual([rowOf('owner')?.status, rowOf('owner')?.total, rowOf('owner')?.prices[0]?.source], ['complete', 1_000_000 - 200 * 1400 + 2 * 120 * 1400, 'Toss Securities Open API'])
})
