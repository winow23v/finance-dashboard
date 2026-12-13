import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createKrxProvider, krxProducts } from './krx-provider.mjs'

// Rows copied from real KRX OPEN API responses for 2026-12-10 (etp/etf_bydd_trd, etp/etn_bydd_trd).
const etfRows = [
  { BAS_DD: '20261210', ISU_CD: '069500', ISU_NM: 'KODEX 200', TDD_CLSPRC: '83695', CMPPREVDD_PRC: '1675', FLUC_RT: '2.04', NAV: '83572.14',
    TDD_OPNPRC: '84500', TDD_HGPRC: '84900', TDD_LWPRC: '82600', ACC_TRDVOL: '9000000', ACC_TRDVAL: '753000000000', MKTCAP: '21300000000000',
    INVSTASST_NETASST_TOTAMT: '21260752788900', LIST_SHRS: '254500000', IDX_IND_NM: '코스피 200', OBJ_STKPRC_IDX: '823.90', CMPPREVDD_IDX: '15.17', FLUC_RT_IDX: '1.88' },
  { BAS_DD: '20261210', ISU_CD: '360750', ISU_NM: 'TIGER 미국S&P500', TDD_CLSPRC: '23630', CMPPREVDD_PRC: '40', FLUC_RT: '0.17', NAV: '23780.59',
    TDD_OPNPRC: '23600', TDD_HGPRC: '23700', TDD_LWPRC: '23500', ACC_TRDVOL: '3000000', ACC_TRDVAL: '70000000000', MKTCAP: '20400000000000',
    INVSTASST_NETASST_TOTAMT: '20403747664742', LIST_SHRS: '863000000', IDX_IND_NM: 'S&P 500', OBJ_STKPRC_IDX: '6800.10', CMPPREVDD_IDX: '-', FLUC_RT_IDX: '-' },
]
const etnRows = [
  { BAS_DD: '20261210', ISU_CD: '580074', ISU_NM: 'KB BYD 밸류체인 ETN', TDD_CLSPRC: '7805', CMPPREVDD_PRC: '-100', FLUC_RT: '-1.27',
    PER1SECU_INDIC_VAL: '7828.83', TDD_OPNPRC: '7800', TDD_HGPRC: '7805', TDD_LWPRC: '7705', ACC_TRDVOL: '8', ACC_TRDVAL: '62215',
    MKTCAP: '15610000000', INDIC_VAL_AMT: '15657660000', LIST_SHRS: '2000000',
    IDX_IND_NM: 'Indxx China Smart Mobility Value Chain NTR Index', OBJ_STKPRC_IDX: '1881.52', CMPPREVDD_IDX: '18.86', FLUC_RT_IDX: '1.01' },
]

function provider(root, calls = []) {
  return createKrxProvider({ root, key: 'fixture', retryDelays: [0, 0], clock: () => Date.parse('2026-12-10T12:00:00Z'), fetchImpl(url) {
    calls.push(url.pathname)
    if (url.searchParams.get('basDd') !== '20261210') return Response.json({ OutBlock_1: [] })
    if (url.pathname.endsWith('/etf_bydd_trd')) return Response.json({ OutBlock_1: etfRows })
    if (url.pathname.endsWith('/etn_bydd_trd')) return Response.json({ OutBlock_1: etnRows })
    return Response.json({ OutBlock_1: [] })
  } })
}

test('ETF/ETN rows keep product fields; missing values stay null; one request per product and date', async t => {
  const root = await mkdtemp(join(tmpdir(), 'krx-etp-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const calls = []
  const krx = provider(root, calls)
  assert.deepEqual(krxProducts, ['ETF', 'ETN'])
  const etf = await krx.stocks({ market: 'ETF', symbols: ['069500', '360750', '005930'] })
  assert.equal(etf.trades.tradingDate, '2026-12-10')
  assert.deepEqual(etf.items.map(item => [item.symbol, item.name, item.market]), [['069500', 'KODEX 200', 'ETF'], ['360750', 'TIGER 미국S&P500', 'ETF']])
  const [kodex, tiger] = etf.items
  assert.equal(kodex.quote.price, 83695)
  assert.equal(kodex.quote.turnover, 753000000000)
  assert.deepEqual(kodex.details, { nav: 83572.14, netAssets: 21260752788900, indicativeValue: null, indicativeValueAmount: null,
    underlying: { name: '코스피 200', value: 823.9, change: 15.17, changePercent: 1.88 } })
  assert.deepEqual(tiger.details.underlying, { name: 'S&P 500', value: 6800.1, change: null, changePercent: null })
  const etn = await krx.stocks({ market: 'ETN', q: 'BYD' })
  assert.equal(etn.items[0].details.indicativeValue, 7828.83)
  assert.equal(etn.items[0].details.nav, null)
  await krx.stocks({ market: 'ETF', q: 'KODEX' })
  assert.equal(calls.filter(path => path.endsWith('/etf_bydd_trd')).length, 1)
  assert.equal(await krx.productOf('069500'), 'ETF')
  assert.equal(await krx.productOf('580074'), 'ETN')
  assert.equal(await krx.productOf('005930'), null)
  const names = await krx.savedProductNames(['069500', '580074', '005930'])
  assert.deepEqual([...names.keys()].sort(), ['069500', '580074'])
  assert.deepEqual(names.get('069500'), { name: 'KODEX 200', market: 'ETF' })
  assert.equal(names.get('580074').market, 'ETN')
  assert.equal(calls.filter(path => path.endsWith('/etf_bydd_trd')).length, 1, 'saved snapshots only')
})

test('ETF history comes from saved daily files and stops at the first uncollected day', async t => {
  const root = await mkdtemp(join(tmpdir(), 'krx-etp-history-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'ohlcv-ETF-2026-12-09.json'), JSON.stringify({ date: '2026-12-09', rows: [['069500', 82000, 82500, 81800, 82020, 8000000]] }))
  const krx = provider(root)
  const history = await krx.stockHistory('069500')
  assert.equal(history.market, 'ETF')
  assert.equal(history.name, 'KODEX 200')
  assert.deepEqual(history.history.bars.map(bar => [bar.tradingDate, bar.close]), [['2026-12-09', 82020], ['2026-12-10', 83695]])
  assert.equal(history.coverage.shortfallReason, 'not-collected')
  assert.equal(history.details.nav, 83572.14)
  const saved = JSON.parse(await readFile(join(root, 'ohlcv-ETF-2026-12-10.json'), 'utf8'))
  assert.equal(saved.rows.length, 2)
  assert.equal(await krx.stockHistory('999999'), null)
})

test('recent closes for sparklines come only from saved days and stop at the first gap', async t => {
  const root = await mkdtemp(join(tmpdir(), 'krx-recent-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const day = (date, rows) => writeFile(join(root, 'ohlcv-ETF-' + date + '.json'), JSON.stringify({ date, rows }))
  await day('2026-12-09', [['069500', 82000, 82500, 81800, 82020, 8000000]])
  await day('2026-12-07', [['069500', 81000, 81500, 80800, 81010, 8000000]]) // 12-08 is missing: not bridged
  const calls = []
  const krx = provider(root, calls)
  const recent = await krx.recentCloses('ETF', ['069500', '360750', '999999'])
  assert.deepEqual([...recent], [['069500', { closes: [82020, 83695], from: '2026-12-09', to: '2026-12-10' }]])
  assert.equal(calls.filter(path => path.endsWith('/etf_bydd_trd')).length, 1, 'no upstream history requests')
})

test('a published price without a valid traded day is not a current ETF history bar', async t => {
  const root = await seededCache(t)
  const path = join(root, 'etp-etf_bydd_trd.json')
  const snapshot = JSON.parse(await readFile(path, 'utf8'))
  snapshot.data.rows[0].volume = 0
  await writeFile(path, JSON.stringify(snapshot))
  const krx = createKrxProvider({ root, key: 'fixture', scheduledOnly: true, clock: () => Date.parse('2026-12-11T03:00:00Z') })
  const detail = await krx.stockHistory('069500')
  assert.equal(detail.coverage.shortfallReason, 'no-trade')
  assert.equal(detail.coverage.isLatest, false)
  assert.equal(detail.history.bars.length, 0)
  assert.equal(detail.quote.price, 83695)
})

test('market overview and issuer lists stay limited to KOSPI/KOSDAQ', async t => {
  const root = await mkdtemp(join(tmpdir(), 'krx-etp-scope-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const krx = provider(root)
  await krx.stocks({ market: 'ETF', symbols: ['069500'] })
  const issues = await krx.listIssues()
  assert.ok(issues.every(issue => issue.market === 'KOSPI' || issue.market === 'KOSDAQ'))
})

// Past days: same rows shifted to the requested date; 2026-12-04 has no ETN rows (product absent, never interpolated).
function backfillProvider(root, calls, { status = 200, clock = () => Date.parse('2026-12-11T03:00:00Z') } = {}) {
  return createKrxProvider({ root, key: 'fixture', retryDelays: [0, 0], clock, fetchImpl(url) {
    const basDd = url.searchParams.get('basDd')
    calls.push(url.pathname.split('/').at(-1) + ':' + basDd)
    if (status !== 200) return new Response('{}', { status, headers: { 'retry-after': '60' } })
    const rows = url.pathname.endsWith('/etf_bydd_trd') ? etfRows : basDd === '20261204' ? [] : etnRows
    return Response.json({ OutBlock_1: rows.map(row => ({ ...row, BAS_DD: basDd })) })
  } })
}

test('ETF/ETN backfill: capped batch, skips saved days, never overwrites, resumes from saved progress', async t => {
  const root = await mkdtemp(join(tmpdir(), 'krx-etp-backfill-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const calls = []
  await provider(root).stocks({ market: 'ETF', q: 'KODEX' })
  await provider(root).stocks({ market: 'ETN', q: 'BYD' })
  const kept = JSON.stringify({ date: '2026-12-09', rows: [['069500', 1, 1, 1, 1, 1]], noTrades: [], tradeData: {} })
  await writeFile(join(root, 'ohlcv-ETF-2026-12-09.json'), kept)
  const krx = backfillProvider(root, calls)
  const plan = await krx.etpBackfill({ targetSessions: 5 })
  assert.equal(plan.products.ETF.cachedSessions, 2)
  assert.equal(plan.requestsNeeded, 3 + 4)
  assert.equal(calls.length, 0, 'a plan makes no request')
  const first = await krx.etpBackfill({ dryRun: false, targetSessions: 5, maxRequests: 4 })
  assert.equal(first.requested, 4)
  assert.equal(first.stopped, 'RUN_LIMIT')
  assert.equal(await readFile(join(root, 'ohlcv-ETF-2026-12-09.json'), 'utf8'), kept, 'existing day untouched')
  assert.ok(calls.every(call => !call.endsWith('20261209') || call.startsWith('etn')))
  const second = await krx.etpBackfill({ dryRun: false, targetSessions: 5 })
  assert.equal(second.requested, 3)
  assert.equal(second.stopped, null)
  assert.equal(new Set(calls).size, calls.length, 'no day requested twice')
  const etn = JSON.parse(await readFile(join(root, 'ohlcv-ETN-2026-12-04.json'), 'utf8'))
  assert.deepEqual(etn.rows, [])
  const progress = JSON.parse(await readFile(join(root, 'etp-backfill.json'), 'utf8'))
  assert.equal(progress.requests.length, 7)
  assert.equal(progress.dates['ETN:2026-12-04'].status, 'not-published')
  assert.equal((await krx.etpBackfill({ targetSessions: 5 })).requestsNeeded, 1, 'only the unpublished ETN day remains')
})

test('ETF/ETN backfill: 429 pauses it, the daily cap and the shared reserve hold', async t => {
  const root = await mkdtemp(join(tmpdir(), 'krx-etp-limit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await provider(root).stocks({ market: 'ETF', q: 'KODEX' })
  const calls = []
  const limited = await backfillProvider(root, calls, { status: 429 }).etpBackfill({ dryRun: false, targetSessions: 5 })
  assert.equal(limited.stopped, 'PROVIDER_RATE_LIMITED')
  assert.equal(calls.length, 1)
  const progress = JSON.parse(await readFile(join(root, 'etp-backfill.json'), 'utf8'))
  assert.equal(limited.pausedUntil, '2026-12-11T09:00:00.000Z')
  assert.equal(progress.pausedUntil, Date.parse(limited.pausedUntil))
  const paused = await backfillProvider(root, calls).etpBackfill({ dryRun: false, targetSessions: 5 })
  assert.equal(paused.stopped, 'PROVIDER_RATE_LIMITED')
  assert.equal(paused.allowance, 0)
  assert.equal(calls.length, 1, 'no call while paused')
  progress.pausedUntil = 0
  progress.requests = Array(100).fill(Date.parse('2026-12-11T02:00:00Z'))
  await writeFile(join(root, 'etp-backfill.json'), JSON.stringify(progress))
  const ledger = JSON.parse(await readFile(join(root, 'krx-request-budget.json'), 'utf8'))
  assert.equal(ledger.blockedUntil, Date.parse('2026-12-11T03:30:00Z'), 'a short Retry-After keeps the shared 30-minute minimum')
  ledger.blockedUntil = 0
  await writeFile(join(root, 'krx-request-budget.json'), JSON.stringify(ledger))
  const capped = await backfillProvider(root, calls).etpBackfill({ dryRun: false, targetSessions: 5 })
  assert.equal(capped.stopped, 'KRX_ETP_DAILY_LIMIT')
  assert.equal(calls.length, 1)
  progress.requests = []
  await writeFile(join(root, 'etp-backfill.json'), JSON.stringify(progress))
  ledger.requests = Array(250).fill(Date.parse('2026-12-11T02:00:00Z'))
  await writeFile(join(root, 'krx-request-budget.json'), JSON.stringify(ledger))
  const reserved = await backfillProvider(root, calls).etpBackfill({ dryRun: false, targetSessions: 5 })
  assert.equal(reserved.allowance, 0)
  assert.equal(reserved.stopped, 'KRX_SHARED_RESERVE')
  assert.equal(calls.length, 1)
})

test('opt-in automatic ETF/ETN batch runs once after the evening scheduled collection only', async t => {
  for (const auto of [false, true]) {
    const root = await mkdtemp(join(tmpdir(), 'krx-etp-auto-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const calls = []
    const krx = createKrxProvider({ root, key: 'fixture', retryDelays: [0, 0], scheduledOnly: true, etpBackfillAuto: auto, log() {},
      clock: () => Date.parse('2026-12-10T12:20:00Z'), fetchImpl(url) {
        const basDd = url.searchParams.get('basDd')
        calls.push(url.pathname.split('/').at(-1) + ':' + basDd)
        const rows = url.pathname.endsWith('/etf_bydd_trd') ? etfRows : url.pathname.endsWith('/etn_bydd_trd') ? etnRows : []
        return Response.json({ OutBlock_1: rows.map(row => ({ ...row, BAS_DD: basDd })) })
      } })
    await krx.collect()
    await krx.collect()
    const past = calls.filter(call => call.includes('_bydd_trd:') && !call.endsWith('20261210') && call.startsWith('et'))
    assert.equal(past.length, auto ? 100 : 0)
  }
})

async function seededCache(t) {
  const root = await mkdtemp(join(tmpdir(), 'krx-etp-recovery-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const krx = provider(root)
  for (const market of krxProducts) await krx.stocks({ market })
  return root
}

test('ETF/ETN records the last permitted attempt on disk before dispatch, including across a restart', async t => {
  const root = await seededCache(t)
  const now = Date.parse('2026-12-11T03:00:00Z')
  const progress = join(root, 'etp-backfill.json')
  const saved = { version: 1, requests: Array(99).fill(now - 1000), pausedUntil: 0, resumeFrom: null, dates: {} }
  await writeFile(progress, JSON.stringify(saved))
  let atDispatch
  const krx = createKrxProvider({ root, key: 'fixture', clock: () => now, async fetchImpl() {
    atDispatch = JSON.parse(await readFile(progress, 'utf8'))
    return new Response(null, { status: 503 })
  } })
  const result = await krx.etpBackfill({ dryRun: false, targetSessions: 2 })
  assert.equal(atDispatch.requests.length, 100)
  assert.equal(atDispatch.dates['ETF:2026-12-09'].status, 'pending')
  assert.equal(result.stopped, 'KRX_ETP_DAILY_LIMIT')
  // Simulate process exit after dispatch and before a response was recorded.
  await writeFile(progress, JSON.stringify(atDispatch))
  const calls = []
  const restarted = backfillProvider(root, calls)
  const plan = await restarted.etpBackfill({ targetSessions: 2 })
  assert.equal(plan.products.ETF.waiting, 1)
  assert.equal(plan.allowance, 0)
  await restarted.etpBackfill({ dryRun: false, targetSessions: 2 })
  assert.deepEqual(calls, [])
  const nextDay = await backfillProvider(root, calls, { clock: () => now + 86_400_000 }).etpBackfill({ targetSessions: 2 })
  assert.equal(nextDay.usedLast24h, 0)
  assert.equal(nextDay.requestsNeeded, 2)
})

test('an unpublished known member session can be filled later and does not become a permanent gap', async t => {
  const root = await seededCache(t)
  let now = Date.parse('2026-12-11T03:00:00Z')
  const calls = []
  const krx = createKrxProvider({ root, key: 'fixture', clock: () => now, scheduledOnly: true, log() {}, fetchImpl(url) {
    const date = url.searchParams.get('basDd')
    const etn = url.pathname.endsWith('/etn_bydd_trd')
    calls.push(date)
    const rows = !etn ? etfRows : calls.length === 2 ? [] : etnRows
    return Response.json({ OutBlock_1: rows.map(row => ({ ...row, BAS_DD: date })) })
  } })
  const batch = { dryRun: false, targetSessions: 2 }
  const first = await krx.etpBackfill(batch)
  assert.equal(first.notPublished, 1)
  await assert.rejects(readFile(join(root, 'ohlcv-ETN-2026-12-09.json')), { code: 'ENOENT' })
  const waiting = await krx.etpBackfill(batch)
  assert.equal(waiting.products.ETN.waiting, 1)
  assert.equal(waiting.requested, 0)
  now += 21 * 3_600_000
  const retried = await krx.etpBackfill(batch)
  assert.equal(retried.saved, 1)
  assert.deepEqual(calls, ['20261209', '20261209', '20261209'])
  const detail = await krx.stockHistory('580074')
  assert.deepEqual(detail.history.bars.map(bar => bar.tradingDate), ['2026-12-09', '2026-12-10'])
})

test('ETF/ETN backfill preserves unreadable files and files arriving during a request', async t => {
  const root = await seededCache(t)
  const path = join(root, 'ohlcv-ETF-2026-12-09.json')
  const original = '{"date":'
  await writeFile(path, original)
  const calls = []
  await assert.rejects(backfillProvider(root, calls).etpBackfill({ dryRun: false, targetSessions: 2 }), { code: 'KRX_HISTORY_CACHE_FAILED' })
  assert.deepEqual(calls, [])
  assert.equal(await readFile(path, 'utf8'), original)

  const raceRoot = await seededCache(t)
  const arrival = join(raceRoot, 'ohlcv-ETF-2026-12-09.json')
  const krx = createKrxProvider({ root: raceRoot, key: 'fixture', clock: () => Date.parse('2026-12-11T03:00:00Z'),
    async fetchImpl() {
      await writeFile(arrival, original)
      return Response.json({ OutBlock_1: etfRows.map(row => ({ ...row, BAS_DD: '20261209' })) })
    } })
  const result = await krx.etpBackfill({ dryRun: false, targetSessions: 2 })
  assert.equal(result.stopped, 'KRX_HISTORY_CACHE_FAILED')
  assert.equal(await readFile(arrival, 'utf8'), original)
})

test('manual ETF/ETN batches yield when a scheduled window begins between requests', async t => {
  const root = await seededCache(t)
  let now = Date.parse('2026-12-11T12:14:59Z')
  let calls = 0
  const krx = createKrxProvider({ root, key: 'fixture', clock: () => now, fetchImpl(url) {
    now += 2_000
    calls++
    return Response.json({ OutBlock_1: etfRows.map(row => ({ ...row, BAS_DD: url.searchParams.get('basDd') })) })
  } })
  const result = await krx.etpBackfill({ dryRun: false, targetSessions: 2 })
  assert.equal(result.stopped, 'KRX_BACKFILL_COLLECTION_WINDOW')
  assert.equal(calls, 1)
  await assert.rejects(krx.etpBackfill({ dryRun: false, targetSessions: 2 }), { code: 'KRX_BACKFILL_COLLECTION_WINDOW' })
  assert.equal(calls, 1)
})

test('an ETP access failure during a scheduled collection suppresses the optional historical batch', async t => {
  const root = await seededCache(t)
  const dates = []
  const krx = createKrxProvider({ root, key: 'fixture', scheduledOnly: true, etpBackfillAuto: true,
    clock: () => Date.parse('2026-12-11T12:20:00Z'), log() {}, fetchImpl(url) {
      dates.push(url.searchParams.get('basDd'))
      if (url.pathname.endsWith('/etn_bydd_trd')) return new Response(null, { status: 403 })
      const rows = url.pathname.endsWith('/etf_bydd_trd') ? etfRows : []
      return Response.json({ OutBlock_1: rows.map(row => ({ ...row, BAS_DD: '20261211' })) })
    } })
  await krx.collect()
  assert.equal(dates.length, 8)
  assert.deepEqual([...new Set(dates)], ['20261211'])
  await assert.rejects(readFile(join(root, 'etp-backfill.json')), { code: 'ENOENT' })
})
