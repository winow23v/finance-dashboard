import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createPersistentBudget } from './dart-collection-queue-provider.mjs'
import { classifyPeriodicReport, createFilingState, createFilingWatcher } from './dart-filing-watch-provider.mjs'
import { createDartFinancialCollector } from './dart-financials-provider.mjs'
import { buildInterim } from './dart-interim-provider.mjs'
import { ProviderError } from './public-provider.mjs'

const corp = '99990001', symbol = '005930', day = 86_400_000
const memoryStore = () => { let value = null; return { load: async () => value && JSON.parse(value), save: async next => { value = JSON.stringify(next) } } }
const issue = { symbol, market: 'KOSPI', shareClass: '보통주', name: 'fixture', asOf: '2026-01-01', isin: 'KR7005930003' }

// A fake DART: `filings` is the filing list, statements follow `served` (which may lag behind the list).
function fixture(root, { start = '2026-11-27T12:00Z', store = memoryStore() } = {}) {
  let now = Date.parse(start)
  const calls = []
  const filings = []
  const served = new Map()
  const file = (name, receipt) => filings.push({ corp_code: corp, rcept_no: receipt, rcept_dt: receipt.slice(0, 8), report_nm: name })
  const publish = (year, code, receipt) => served.set(year + code, receipt)
  const requestRows = async (path, params) => {
    calls.push(path)
    if (path === 'list.json') return filings
    const receipt = served.get(params.bsns_year + params.reprt_code)
    if (!receipt) return []
    const base = { corp_code: corp, stock_code: symbol, bsns_year: params.bsns_year, reprt_code: params.reprt_code, rcept_no: receipt, currency: 'KRW' }
    if (path === 'fnlttSinglAcnt.json') {
      const end = { 11011: '12.31', 11013: '03.31', 11012: '06.30', 11014: '09.30' }[params.reprt_code]
      return ['CFS', 'OFS'].map(fs_div => ({ ...base, fs_div, sj_div: 'BS', thstrm_dt: params.bsns_year + '.' + end + ' 현재' }))
    }
    const annual = params.reprt_code === '11011'
    return [{ ...base, sj_div: 'IS', account_id: 'ifrs-full_Revenue', account_nm: '매출액', thstrm_amount: annual ? '1000' : '200',
      ...(!annual && { thstrm_add_amount: '600', frmtrm_q_amount: '150', frmtrm_add_amount: '500' }) }]
  }
  const state = createFilingState({ store, clock: () => now })
  const collect = createDartFinancialCollector({ root, issueFor: () => issue, requestRows, clock: () => now, source: 'fixture', filings: state,
    catalog: async () => [{ ticker: symbol, id: corp, name: 'fixture' }] })
  const queued = []
  const watcher = createFilingWatcher({ state, tracked: collect.tracked, clock: () => now, enqueue: value => queued.push(value),
    requestPage: async () => ({ rows: filings, totalPage: 1 }) })
  for (const year of ['2023', '2024', '2025']) {
    const receipt = (Number(year) + 1) + '0315000001'
    publish(year, '11011', receipt); file(`사업보고서 (${year}.12)`, receipt)
  }
  const reader = source => createDartFinancialCollector({ root, issueFor: () => issue, requestRows, clock: () => now, source, filings: state,
    catalog: async () => [{ ticker: symbol, id: corp, name: 'fixture' }] })
  return { collect, reader, watcher, state, store, calls, filings, queued, file, publish, advance: ms => { now += ms } }
}
const temporary = async t => { const root = await mkdtemp(join(tmpdir(), 'dart-watch-')); t.after(() => rm(root, { recursive: true, force: true })); return root }

test('only December periodic reports are classified', () => {
  assert.deepEqual(classifyPeriodicReport('[기재정정]분기보고서 (2026.09)'), { year: '2026', reportCode: '11014' })
  assert.deepEqual(classifyPeriodicReport('반기보고서 (2026.06)'), { year: '2026', reportCode: '11012' })
  assert.equal(classifyPeriodicReport('분기보고서 (2026.06)'), null)
  assert.equal(classifyPeriodicReport('사업보고서 (2026.03)', '03'), null)
  assert.equal(classifyPeriodicReport('주요사항보고서'), null)
})

test('an unchanged issuer costs no calls, even long after 24 hours, and is not reported stale', async t => {
  const dart = fixture(await temporary(t))
  assert.equal((await dart.collect(symbol)).progress.kind, 'initial')
  await dart.watcher.run()
  assert.deepEqual(dart.queued, [])
  dart.advance(3 * day); await dart.watcher.run(); dart.calls.length = 0
  assert.equal((await dart.collect(symbol)).progress.kind, 'cached')
  assert.deepEqual(dart.calls, [])
  dart.advance(20 * day); await dart.watcher.run()
  const read = await dart.collect.readCached(symbol, '2026-12-20')
  assert.deepEqual(read.years.map(year => year.snapshotStale), [false, false, false])
})

test('a correction is collected once; a lagging statement API keeps the cache and stops retrying', async t => {
  const dart = fixture(await temporary(t))
  await dart.collect(symbol); await dart.watcher.run()
  dart.file('[기재정정]사업보고서 (2025.12)', '20261128000001')
  dart.advance(day); await dart.watcher.run()
  assert.deepEqual(dart.queued, [symbol])
  // Statement API still serves the old receipt.
  dart.calls.length = 0
  const lagging = await dart.collect(symbol)
  assert.equal(lagging.progress.kind, 'filing')
  assert.equal(lagging.years[0].receipt.id, '20260315000001')
  assert.equal((await dart.collect.readCached(symbol, '2026-11-28')).years.find(year => year.year === '2025').snapshotStale, true)
  dart.calls.length = 0
  await dart.collect(symbol)
  assert.deepEqual(dart.calls, [], 'no immediate retry')
  dart.publish('2025', '11011', '20261128000001')
  dart.advance(day)
  assert.equal((await dart.collect(symbol)).years[0].receipt.id, '20261128000001')
  assert.equal(dart.state.status().filings.pending, 0)
  // An attachment-only correction never changes the statements: bounded attempts, then settled.
  dart.file('[첨부정정]사업보고서 (2025.12)', '20261201000001')
  dart.advance(day); await dart.watcher.run()
  for (let i = 0; i < 6; i++) { await dart.collect(symbol); dart.advance(5 * day) }
  assert.equal(dart.state.status().filings.unapplied, 1)
  dart.queued.length = 0; await dart.watcher.run()
  assert.deepEqual(dart.queued, [])
})

test('a correction for a year outside the collected window does not loop', async t => {
  const dart = fixture(await temporary(t))
  await dart.collect(symbol); await dart.watcher.run()
  dart.file('[기재정정]사업보고서 (2019.12)', '20261128000009')
  dart.advance(day); await dart.watcher.run()
  await dart.collect(symbol); dart.queued.length = 0; await dart.watcher.run()
  assert.deepEqual(dart.queued, [])
})

test('a new calendar year keeps the oldest annual slot until the new annual report is filed', async t => {
  const root = await temporary(t)
  const dart = fixture(root)
  await dart.collect(symbol); await dart.watcher.run()
  dart.advance(40 * day); await dart.watcher.run(); dart.calls.length = 0
  const rolled = await dart.collect(symbol)
  assert.deepEqual(dart.calls, [])
  assert.deepEqual(rolled.years.map(year => year.year), ['2025', '2024'])
  const read = await dart.collect.readCached(symbol, '2027-01-06')
  assert.deepEqual(read.years.map(year => year.year).sort(), ['2023', '2024', '2025'])
  dart.advance(70 * day); dart.publish('2026', '11011', '20270315000001'); dart.file('사업보고서 (2026.12)', '20270315000001'); await dart.watcher.run()
  assert.equal((await dart.collect(symbol)).years[0].year, '2026')
})

test('the latest interim report is stored apart and yields YTD, year-over-year and trailing figures', async t => {
  const root = await temporary(t)
  const dart = fixture(root)
  dart.publish('2026', '11014', '20261114000001'); dart.file('분기보고서 (2026.09)', '20261114000001')
  await dart.collect(symbol)
  assert.ok((await readdir(root)).includes(symbol + '-interim.json'))
  const read = await dart.collect.readCached(symbol, '2026-11-27')
  assert.equal(read.years.length, 3)
  const [revenue] = read.interim.metrics
  assert.deepEqual([read.interim.period, revenue.quarter, revenue.yearToDate, revenue.priorYearToDate, revenue.yearOverYearPercent, revenue.trailingTwelveMonths],
    ['q3', '200', '600', '500', 20, '1100'])
  const interim = { status: 'available', reportCode: '11014', year: '2026', fiscalEnd: '2026-09-30', scope: 'OFS',
    accounts: [{ id: 'revenue', basis: 'year-to-date', quality: 'reported', currency: 'KRW', current: { value: '600' }, previous: { value: '500' } }] }
  const mismatch = buildInterim(interim, [{ status: 'available', fiscalEnd: '2025-12-31', scope: 'CFS', accounts: [] }])
  assert.deepEqual([mismatch.trailingReason, mismatch.metrics[0].trailingTwelveMonths], ['consolidation-scope-differs', null])
  assert.equal(buildInterim(interim, []).trailingReason, 'preceding-annual-report-unavailable')
})

test('a failed or budget-limited scan keeps the cursor and cache, and state survives a restart', async t => {
  const dart = fixture(await temporary(t))
  await dart.collect(symbol); await dart.watcher.run()
  const before = dart.state.status()
  const budget = createPersistentBudget({ limit: 1 })
  const failing = createFilingWatcher({ state: dart.state, tracked: dart.collect.tracked, enqueue: () => {}, clock: () => Date.parse('2026-12-01T00:00Z'),
    requestPage: async () => {
      if (!budget.take(Date.now(), 'filing-scan')) throw new ProviderError(503, 'DART_FINANCIAL_BUDGET_EXHAUSTED')
      return { rows: [], totalPage: 3 }
    } })
  await assert.rejects(failing.run(), { code: 'DART_FINANCIAL_BUDGET_EXHAUSTED' })
  assert.equal(dart.state.status().checkedThrough, before.checkedThrough)
  assert.equal(dart.state.status().lastSuccessAt, before.lastSuccessAt)
  const restored = createFilingState({ store: dart.store })
  await restored.load()
  assert.equal(restored.status().checkedThrough, before.checkedThrough)
  assert.deepEqual(budget.status().byKind, { 'filing-scan': 1 })
})

test('only the owner watchlist registers symbols in the collection queue', async t => {
  const { buildApp } = await import('./server.mjs')
  const queued = []
  const dart = Object.assign(async () => ({}), { collectionQueue: { enqueue: (value, priority) => queued.push([value, priority]), stop: async () => {}, status: () => ({}) },
    startCollection: async () => {} })
  let admin = false
  const app = await buildApp({ logger: false, dart, membership: { verify: () => ({ id: 'u' }), read: () => ({ status: 'approved' }), isAdmin: () => admin } })
  t.after(() => app.close())
  const request = { method: 'POST', url: '/api/v1/market/watchlist/observations', headers: { authorization: 'Bearer x.y.z' },
    payload: { items: [{ market: 'KR', exchange: 'XKRX', symbol: '006340' }] } }
  assert.equal((await app.inject(request)).statusCode, 200)
  assert.deepEqual(queued, [])
  admin = true
  assert.equal((await app.inject(request)).statusCode, 200)
  assert.deepEqual(queued, [['006340', 'watchlist']])
})

test('on a filing-deadline day a few tracked issuers are checked one by one instead of paging everything', async () => {
  const issuers = new Map(['1', '2', '3', '4'].map(id => ['9999000' + id, { symbol: '00000' + id, fiscalMonth: '12', receipts: {} }]))
  const calls = [], queued = []
  const state = createFilingState({})
  await createFilingWatcher({ state, tracked: async () => issuers, enqueue: value => queued.push(value), requestPage: async params => {
    calls.push(params.corp_code ?? 'all')
    return { totalPage: params.corp_code ? 1 : 20, rows: params.corp_code === '99990002'
      ? [{ corp_code: '99990002', rcept_no: '20261114000002', rcept_dt: '20261114', report_nm: '분기보고서 (2026.09)' }] : [] }
  } }).run()
  assert.equal(calls.length, 5)
  assert.deepEqual(queued, ['000002'])
  assert.ok(state.status().healthy)
})

// Four issuers on a 20-page day switch to per-issuer checks; the second issuer has three pages.
function paged({ failAt, limit = 100 } = {}) {
  const issuers = new Map(['1', '2', '3', '4'].map(id => ['9999000' + id, { symbol: '00000' + id, fiscalMonth: '12', receipts: {} }]))
  const calls = [], queued = [], state = createFilingState({})
  state.cursor = '2026-11-10'
  const budget = createPersistentBudget({ limit })
  const filing = (corp_code, rcept_no, year) => ({ corp_code, rcept_no, rcept_dt: rcept_no.slice(0, 8), report_nm: `[기재정정]사업보고서 (${year}.12)` })
  const control = { failAt }
  const watcher = createFilingWatcher({ state, tracked: async () => issuers, enqueue: value => queued.push(value), clock: () => Date.parse('2026-11-16T00:00Z'),
    requestPage: async params => {
      if (!budget.take(Date.now(), 'filing-scan')) throw new ProviderError(503, 'DART_FINANCIAL_BUDGET_EXHAUSTED')
      const corp = params.corp_code ?? 'all', page = params.page_no
      calls.push(corp + ':' + page)
      if (control.failAt === corp + ':' + page) throw new ProviderError(503, 'DART_UPSTREAM_TRANSIENT')
      if (corp === 'all') return { totalPage: 20, rows: [] }
      if (corp !== '99990002') return { totalPage: 1, rows: [] }
      return { totalPage: 3, rows: [filing(corp, '2026111' + page + '000001', 2022 + Number(page))] }
    } })
  return { watcher, state, calls, queued, control }
}

test('per-issuer checks read every page before the scan counts as complete', async () => {
  const scan = paged()
  assert.equal((await scan.watcher.run()).complete, true)
  assert.deepEqual(scan.calls, ['all:1', '99990001:1', '99990002:1', '99990002:2', '99990002:3', '99990003:1', '99990004:1'])
  assert.equal(scan.state.status().filings.pending, 3)
  assert.equal(scan.state.cursor, '2026-11-16')
})

test('a failure on a later page keeps the cursor and the next run reads it again without duplicates', async () => {
  const scan = paged({ failAt: '99990002:3' })
  await assert.rejects(scan.watcher.run(), { code: 'DART_UPSTREAM_TRANSIENT' })
  assert.deepEqual([scan.state.cursor, scan.state.lastSuccessAt, scan.state.status().lastScanComplete], ['2026-11-10', null, false])
  assert.equal(scan.state.status().filings.pending, 2)
  assert.deepEqual(scan.queued, ['000002'])
  scan.control.failAt = undefined; scan.calls.length = 0
  await scan.watcher.run()
  assert.ok(scan.calls.includes('99990002:3'))
  assert.equal(scan.state.status().filings.pending, 3)
  assert.deepEqual([scan.state.cursor, scan.state.status().lastScanComplete], ['2026-11-16', true])
})

test('an exhausted budget in the middle of the pages never completes the scan', async () => {
  const scan = paged({ limit: 4 })
  await assert.rejects(scan.watcher.run(), { code: 'DART_FINANCIAL_BUDGET_EXHAUSTED' })
  assert.deepEqual([scan.state.cursor, scan.state.lastSuccessAt, scan.state.status().lastScanComplete], ['2026-11-10', null, false])
  assert.equal(scan.calls.length, 4)
})

test('snapshots saved with a bare source label read back with the collector source object', async t => {
  const dart = fixture(await temporary(t))
  await dart.collect(symbol)
  const official = { name: '금융감독원 OPEN DART', url: 'https://opendart.fss.or.kr/' }
  const read = await dart.reader(official).readCached(symbol, '2026-12-20')
  assert.ok(read.years.length > 0)
  assert.ok(read.years.every(year => year.source === official))
  assert.equal((await dart.collect.readCached(symbol, '2026-12-20')).years[0].source, 'fixture', 'a label-only collector keeps its label')
})
