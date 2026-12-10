import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createAnalysisProvider } from './analysis-provider.mjs'
import { createDartFinancialCollector } from './dart-financials-provider.mjs'
import { parseDividends, parseShareCounts, parseTreasury, readShareCounts } from './dart-shareholder-provider.mjs'
import { createFundamentalsProvider } from './fundamentals-provider.mjs'
import { createIssuerMarketReader } from './issuer-market-coverage-provider.mjs'

// End to end on fixtures: DART rows -> cache -> fundamentals -> analysis response (as JSON).
const clock = () => Date.parse('2026-12-07T03:00:00Z')
const tradingDate = '2026-12-04'
const corpCode = '00113207'
const issue = { symbol: '006340', market: 'KOSPI', isin: 'KR7006340004', shareClass: '보통주', asOf: tradingDate, name: '비식별' }
const preferred = { ...issue, symbol: '006345', isin: 'KR7006341002', shareClass: '우선주' }
const receipts = { '2025|11011': '20260318000001', '2024|11011': '20250318000001', '2023|11011': '20240318000001', '2026|11014': '20261113000001' }
const names = { '2025|11011': '사업보고서 (2025.12)', '2024|11011': '사업보고서 (2024.12)', '2023|11011': '사업보고서 (2023.12)', '2026|11014': '분기보고서 (2026.09)' }
const day = id => id.slice(0, 8)

function rowsFor(path, params, calls) {
  calls.push(path)
  if (path === 'list.json') return Object.entries(receipts).map(([key, rcept_no]) => ({ corp_code: corpCode, rcept_no, rcept_dt: day(rcept_no), report_nm: names[key] }))
  const key = params.bsns_year + '|' + params.reprt_code
  const rcept_no = receipts[key]
  if (!rcept_no) return []
  const year = Number(params.bsns_year), annual = params.reprt_code === '11011'
  const base = { corp_code: corpCode, rcept_no }
  if (path === 'fnlttSinglAcnt.json') {
    const row = { ...base, stock_code: issue.symbol, bsns_year: params.bsns_year, reprt_code: params.reprt_code, fs_div: 'CFS' }
    return [{ ...row, sj_div: 'BS', thstrm_dt: (annual ? year + '.12.31' : year + '.09.30') + ' 현재' },
      // The summary API only ever says IS, even when the full statements use a comprehensive income statement.
      { ...row, sj_div: 'IS', thstrm_dt: `${year}.01.01 ~ ${year}.${annual ? '12.31' : '09.30'}`, frmtrm_dt: `${year - 1}.01.01 ~ ${year - 1}.${annual ? '12.31' : '09.30'}` }]
  }
  if (path === 'fnlttSinglAcntAll.json') {
    const row = (account_id, account_nm, sj_div, now, before, extra) => ({ ...base, bsns_year: params.bsns_year, reprt_code: params.reprt_code,
      account_id, account_nm, sj_div, currency: 'KRW', thstrm_amount: String(now), frmtrm_amount: String(before), ...extra })
    const income = (id, name, now, before) => row(id, name, 'CIS', now, before, annual ? {} : { thstrm_add_amount: String(now * 3), frmtrm_add_amount: String(before * 3), frmtrm_q_amount: String(before) })
    return [income('ifrs-full_Revenue', '매출액', 1000, 800), income('dart_OperatingIncomeLoss', '영업이익', 100, 80),
      income('ifrs-full_ProfitLoss', '당기순이익', 60, 50), income('ifrs-full_ProfitLossAttributableToOwnersOfParent', '지배기업 소유주 귀속 당기순이익', 50, 40),
      row('ifrs-full_Assets', '자산총계', 'BS', 2000, 1600), row('ifrs-full_Liabilities', '부채총계', 'BS', 900, 700),
      row('ifrs-full_Equity', '자본총계', 'BS', 1100, 900), row('ifrs-full_EquityAttributableToOwnersOfParent', '지배기업 소유주지분', 'BS', 1000, 800)]
  }
  const share = { ...base, stlm_dt: annual ? '2025-12-31' : '2026-09-30' }
  if (path === 'stockTotqySttus.json') return [{ ...share, se: '보통주', istc_totqy: '1,000', tesstk_co: '10' },
    { ...share, se: '우선주', istc_totqy: '100', tesstk_co: '-' }, { ...share, se: '합계', istc_totqy: '1,100' }, { ...share, se: '비고', istc_totqy: '-' }]
  if (path === 'alotMatter.json') return [{ ...share, se: '주당 현금배당금(원)', stock_knd: '보통주', thstrm: '100', frmtrm: '80', lwfr: '-' },
    { ...share, se: '주당 현금배당금(원)', stock_knd: '우선주', thstrm: '101', frmtrm: '81', lwfr: '-' },
    { ...share, se: '현금배당수익률(%)', stock_knd: '보통주', thstrm: '1.2', frmtrm: '1.0', lwfr: '-' }]
  if (path === 'tesstkAcqsDspsSttus.json') return [{ ...share, acqs_mth1: '총계', stock_knd: '보통주', change_qy_acqs: '30', change_qy_dsps: '-', change_qy_incnr: '20', trmend_qy: '10' }]
  return []
}

const memberKrx = (listed = 1000) => ({
  cachedIssue: async symbol => symbol === preferred.symbol ? preferred : issue,
  cachedMarketObservation: async item => ({ ...item, tradingDate, marketCap: item.symbol === issue.symbol ? 5000 : 400,
    listedShares: item.symbol === issue.symbol ? listed : 100, listedSharesVerified: true, source: 'KRX OPEN API' }),
  listIssues: async () => [{ ...issue, listedShares: listed }, { ...preferred, listedShares: 100 }],
})

async function setup(t, krx = memberKrx(), requestFile) {
  const root = await mkdtemp(join(tmpdir(), 'company-analysis-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const calls = []
  const collect = createDartFinancialCollector({ root, issueFor: async () => issue, clock, source: 'fixture',
    catalog: async () => [{ ticker: issue.symbol, id: corpCode, name: '비식별' }], requestCompany: async () => ({ induty_code: '28' }),
    requestRows: async (path, params) => rowsFor(path, params, calls), ...(requestFile && { requestFile: async (path, params) => { calls.push(path); return requestFile(path, params) } }) })
  const readMarket = createIssuerMarketReader(krx, [], async (symbol, date) => (await collect.readCached(symbol, date)).shareholder?.shares ?? null)
  const fundamentals = createFundamentalsProvider({ readFinancials: collect.readCached, readMarket, clock })
  const analysis = createAnalysisProvider({ fundamentals, marketDate: async () => tradingDate, clock })
  return { root, collect, calls, analysis: async () => {
    const data = JSON.parse(JSON.stringify(await analysis('kr', issue.symbol)))
    if (process.env.ANALYSIS_DUMP && data.interim) await writeFile(process.env.ANALYSIS_DUMP, JSON.stringify(data))
    return data
  } }
}
const metric = (data, id, label) => data.questions.find(item => item.id === id).metrics.find(item => item.label === label).value

test('a cached Q3 report, annual ratios and verified valuation reach the analysis response', async t => {
  const { collect, calls, analysis } = await setup(t)
  assert.equal((await collect(issue.symbol)).progress.status, 'complete')
  const data = await analysis()
  assert.equal(data.asOf, tradingDate)
  assert.deepEqual([data.interim.year, data.interim.period, data.interim.scope], ['2026', 'q3', 'CFS'])
  assert.equal(data.interim.metrics.find(row => row.id === 'revenue').trailingTwelveMonths, String(1000 + 3000 - 2400))
  assert.equal(data.interimStatus, undefined)
  // Comprehensive-income statements now resolve the annual period.
  assert.equal(metric(data, 3, 'ROE'), (50 / 900 * 100).toFixed(1) + '%')
  assert.equal(metric(data, 2, '매출 성장률'), '25.0%')
  assert.equal(metric(data, 3, 'ROA'), (60 / 1800 * 100).toFixed(1) + '%')
  // Common 5,000 + preferred 400, verified by exact DART share counts.
  assert.equal(data.valuation.per, 5400 / 50)
  assert.equal(data.valuation.pbr, 5400 / 1000)
  assert.equal(data.valuation.psr, 5400 / 1000)
  assert.equal(data.valuation.ttmPer, 5400 / (50 + 150 - 120))
  assert.equal(data.shareholder.dividends.years[0].perShare, '100')
  assert.equal(data.shareholder.treasury.cancelled, 20)
  // Nothing is requested again while the receipts are unchanged.
  calls.length = 0
  await collect(issue.symbol)
  assert.deepEqual(calls, [])
})

test('a share count that no longer matches KRX keeps valuation unavailable with the reason', async t => {
  const { collect, analysis } = await setup(t, memberKrx(1001))
  await collect(issue.symbol)
  const data = await analysis()
  assert.equal(data.valuation.per, null)
  assert.equal(data.valuation.psr, null)
  assert.match(data.valuation.reason, /주식수/)
})

test('nothing collected yields no interim block and no annual series', async t => {
  const { analysis } = await setup(t)
  const data = await analysis()
  assert.equal(data.interim, undefined)
  assert.equal(data.annual.length, 0)
})

const rewrite = async (root, name, change) => {
  const path = join(root, issue.symbol + name)
  const saved = JSON.parse(await readFile(path, 'utf8'))
  change(saved.statement)
  await writeFile(path, JSON.stringify(saved))
}

test('a stored interim report that cannot be shown carries its reason to the response', async t => {
  const { root, collect, analysis } = await setup(t)
  await collect(issue.symbol)
  await rewrite(root, '-interim.json', statement => { statement.receipt.filedAt = null })
  const data = await analysis()
  assert.equal(data.interim, undefined)
  assert.equal(data.interimStatus, 'filing-date-unverified')
})

test('without a verified annual period, no income-based multiple is shown', async t => {
  const { root, collect, analysis } = await setup(t)
  await collect(issue.symbol)
  for (const year of ['2025', '2024', '2023']) await rewrite(root, `-${Number(year) % 3}.json`, statement => { statement.incomePeriods = {} })
  const { valuation } = await analysis()
  assert.deepEqual([valuation.per, valuation.psr, valuation.ttmPer, valuation.ttmPsr], [null, null, null, null])
  assert.equal(valuation.pbr, 5400 / 1000)
})

test('shareholder rows: unknown classes and labels stay unavailable', () => {
  const base = { corp_code: corpCode, rcept_no: '20260318000001', stlm_dt: '2025-12-31' }
  assert.equal(parseShareCounts([{ ...base, se: '보통주', istc_totqy: '10' }, { ...base, se: '합계', istc_totqy: '12' }], corpCode), null)
  assert.equal(parseDividends([{ ...base, se: '다른 항목', thstrm: '1' }], corpCode, '2025'), null)
  assert.equal(parseTreasury([{ ...base, acqs_mth1: '소계', stock_knd: '보통주' }], corpCode, '2025'), null)
})

// Counts as printed in 삼성전자's public filings (section "주식의 총수 등"); the row shape follows OPEN DART stockTotqySttus.
// The Q3 2026 and Q1 2026 reports print no table there. These are not captured API responses.
const shareRows = (receiptId, asOf, common, preferred, held = ['-', '-']) => {
  const base = { corp_code: '00126380', rcept_no: receiptId, stlm_dt: asOf }
  const text = value => value.toLocaleString('en-US')
  return [['보통주', common, held[0]], ['우선주', preferred, held[1]], ['합계', common + preferred, held[0]]]
    .map(([se, count, treasury]) => ({ ...base, se, istc_totqy: text(count), tesstk_co: treasury,
      distb_stock_co: text(count - Number(String(treasury).replaceAll(',', '') === '-' ? 0 : String(treasury).replaceAll(',', ''))) }))
}
const halfRows = shareRows('20260814003699', '2026-06-30', 5846278608, 802371203, ['82,086,705', '-'])
const blankRows = ['보통주', '우선주', '합계'].map(se => ({ corp_code: '00126380', rcept_no: '20261116001482', se, istc_totqy: '-', stlm_dt: '2026-09-30' }))

test('share counts: issued (not outstanding) per class, the total is never added again, and failures are named', () => {
  const annual = parseShareCounts(shareRows('20260310002820', '2025-12-31', 5919637922, 815974664, ['91,828,987', '13,603,461']), '00126380')
  assert.deepEqual([annual.common, annual.preferred, annual.total, annual.treasuryCommon], [5919637922, 815974664, 6735612586, 91828987])
  const reason = rows => readShareCounts(rows, '00126380').reason
  assert.equal(reason(halfRows), null)
  assert.equal(reason([]), 'not-published')
  assert.equal(reason(blankRows), 'not-published')
  assert.equal(reason(halfRows.map(row => ({ ...row, corp_code: '00000000' }))), 'issuer-mismatch')
  assert.equal(reason(halfRows.slice(0, 2)), 'share-class-unmapped')
  assert.equal(reason([halfRows[0], halfRows[2]]), 'count-unverified')
  assert.equal(reason(halfRows.map(row => ({ ...row, istc_totqy: 'n/a' }))), 'count-unverified')
  assert.equal(reason(halfRows.map((row, index) => ({ ...row, rcept_no: index ? row.rcept_no : '20260101000001' }))), 'receipt-unverified')
  assert.equal(reason(halfRows.map(row => ({ ...row, stlm_dt: '2026-09-30' }))), 'basis-date-unverified')
})

async function cachedIssuer(t, quarterRows) {
  const root = await mkdtemp(join(tmpdir(), 'share-fallback-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const at = () => Date.parse('2026-12-09T03:00:00Z')
  const common = { symbol: '005930', market: 'KOSPI', isin: 'KR7005930003', shareClass: '보통주', asOf: '2026-12-07' }
  const mapping = { status: 'exact-code', issue: common, issuer: { corpCode: '00126380', name: 'x' }, issueAsOf: common.asOf, sector: 'non-financial' }
  const save = (name, year, statement) => writeFile(join(root, '005930-' + name + '.json'),
    JSON.stringify({ version: 1, corpCode: '00126380', year, savedAt: at() - 86_400_000, mapping, statement }))
  const report = (year, reportCode, fiscalEnd, id) => ({ year, reportCode, status: 'available', fiscalEnd, accounts: [],
    receipt: { id, filedAt: day(id).replace(/^(....)(..)(..)$/, '$1-$2-$3') } })
  for (const [slot, year, id] of [[0, '2025', '20260310002820'], [2, '2024', '20250311001085'], [1, '2023', '20240312000736']])
    await save(slot, year, report(year, '11011', year + '-12-31', id))
  await save('interim', '2026', report('2026', '11014', '2026-09-30', '20261116001482'))
  const dividends = { receiptId: '20260310002820', publishedOn: '2026-03-10', year: '2025', years: [] }
  // What the previous release stored: the newest receipt marked as checked, with no count.
  await save('extras', '2025', { year: '2025', status: 'available', accounts: [], annualReceipt: '20260310002820',
    sharesReceipt: '20261116001482', shares: null, dividends, treasury: null })
  const calls = []
  const collect = createDartFinancialCollector({ root, clock: at, source: 'x', issueFor: async () => common,
    catalog: async () => [{ ticker: '005930', id: '00126380', name: 'x' }],
    filings: { load: async () => {}, healthy: () => true, due: () => false, settle() {}, defer() {}, save: async () => {}, entry: () => null },
    requestRows: async (path, params) => {
      calls.push([path, params.bsns_year, params.reprt_code].join(' '))
      return params.reprt_code === '11014' ? quarterRows : halfRows
    } })
  return { root, collect, calls, common, dividends }
}

test('a quarterly report without a share table falls back to the half-year report, reprocessing only the failed counts', async t => {
  const { root, collect, calls, common, dividends } = await cachedIssuer(t, [])
  const statements = async () => Promise.all(['0', '1', '2', 'interim'].map(name => readFile(join(root, '005930-' + name + '.json'), 'utf8')))
  const before = await statements()
  await collect('005930')
  assert.deepEqual(calls, ['stockTotqySttus.json 2026 11014', 'stockTotqySttus.json 2026 11012'])
  assert.deepEqual(await statements(), before)
  const read = await collect.readCached('005930', '2026-12-07')
  assert.equal(read.shareholder.sharesStatus, 'collected')
  assert.deepEqual(read.shareholder.dividends, dividends)
  assert.deepEqual([read.shareholder.shares.receiptId, read.shareholder.shares.asOf, read.shareholder.shares.publishedOn],
    ['20260814003699', '2026-06-30', '2026-08-14'])
  calls.length = 0
  await collect('005930')
  assert.deepEqual(calls, [])

  const preferredIssue = { ...common, symbol: '005935', isin: 'KR7005931001', shareClass: '우선주' }
  const coverage = async listed => {
    const issues = [common, preferredIssue].map(item => ({ ...item, listedShares: listed[item.symbol] }))
    const memberKrx = { listIssues: async () => issues, cachedIssue: async symbol => issues.find(item => item.symbol === symbol),
      cachedMarketObservation: async item => ({ ...item, tradingDate: '2026-12-07', listedShares: listed[item.symbol], listedSharesVerified: true }) }
    return (await createIssuerMarketReader(memberKrx, [], async () => read.shareholder.shares)('005930', '2026-12-07')).coverage
  }
  const verified = await coverage({ '005930': 5846278608, '005935': 802371203 })
  assert.equal(verified.status, 'verified', verified.reason)
  assert.deepEqual(verified.issues.map(item => item.listedShares), [5846278608, 802371203])
  assert.equal((await coverage({ '005930': 5846278608, '005935': 815974664 })).reason, 'issuer-share-count-mismatch')
})

test('an unverifiable quarterly table is not replaced by an older one, and the failure is not requested again', async t => {
  const { collect, calls } = await cachedIssuer(t, [halfRows[0], halfRows[2]].map(row => ({ ...row, rcept_no: '20261116001482', stlm_dt: '2026-09-30' })))
  await collect('005930')
  await collect('005930')
  assert.deepEqual(calls, ['stockTotqySttus.json 2026 11014'])
  const read = await collect.readCached('005930', '2026-12-07')
  assert.equal(read.shareholder.shares, null)
  assert.equal(read.shareholder.sharesStatus, 'count-unverified')
})

// Minimal ZIP writer for the fixture (deflate entries), so the collector reads a real archive.
async function zipOf(files) {
  const { deflateRawSync, crc32 } = await import('node:zlib')
  const locals = [], centrals = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), packed = deflateRawSync(data), nameBytes = Buffer.from(name)
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(8, 8)
    header.writeUInt32LE(crc32(data), 14); header.writeUInt32LE(packed.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(nameBytes.length, 26)
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10)
    central.writeUInt32LE(crc32(data), 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42)
    locals.push(header, nameBytes, packed); centrals.push(central, nameBytes)
    offset += 30 + nameBytes.length + packed.length
  }
  const directory = Buffer.concat(centrals), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10)
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

test('segment revenue is collected once per annual receipt and reaches question 1; a filer without segments is remembered', async t => {
  const fixture = name => readFile(new URL('./test-fixtures/' + name, import.meta.url), 'utf8')
  const archive = await zipOf({ 'x.xbrl': await fixture('dart-segments-005930-2024.xbrl'), 'x_lab-ko.xml': await fixture('dart-segments-005930-2024_lab-ko.xml') })
  const asked = []
  const { collect, calls, analysis } = await setup(t, memberKrx(), async (path, params) => { asked.push(params); return archive })
  await collect(issue.symbol)
  assert.deepEqual(asked, [{ rcept_no: receipts['2025|11011'], reprt_code: '11011' }])
  const data = await analysis()
  assert.equal(data.questions[0].status, 'available')
  assert.deepEqual(data.segments.rows.map(row => row.name), ['DX 부문', 'DS 부문', 'SDC', 'Harman'])
  assert.equal(data.segments.receiptId, receipts['2025|11011'])
  assert.equal(data.segments.reconciling[0].revenue, -28515480000000)
  calls.length = 0
  await collect(issue.symbol)
  assert.deepEqual(calls, [])

  const none = await setup(t, memberKrx(), async () => null)
  await none.collect(issue.symbol)
  assert.equal((await none.analysis()).questions[0].status, 'unavailable')
  assert.match((await none.analysis()).questions[0].reason, /태그가 없습니다/)
  none.calls.length = 0
  await none.collect(issue.symbol)
  assert.deepEqual(none.calls, [])
})

test('an existing extras cache gains segments with one request; shares, dividends and treasury are not requested again', async t => {
  const calls = []
  const legacy = await setup(t, memberKrx())
  await legacy.collect(issue.symbol)
  // Same cache directory semantics: run the segment-aware collector over a cache written without segments.
  const { root } = legacy
  const upgraded = createDartFinancialCollector({ root, issueFor: async () => issue, clock, source: 'fixture',
    catalog: async () => [{ ticker: issue.symbol, id: corpCode, name: '비식별' }], requestCompany: async () => ({ induty_code: '28' }),
    requestRows: async (path, params) => rowsFor(path, params, calls), requestFile: async path => { calls.push(path); return null } })
  calls.length = 0
  await upgraded(issue.symbol)
  assert.deepEqual(calls, ['fnlttXbrl.xml'])
})

test('an oversized or malformed XBRL answer is remembered as unreadable; a transport failure is retried next time', async t => {
  const { invalidResponse, ProviderError } = await import('./public-provider.mjs')
  const bad = await setup(t, memberKrx(), async () => { throw invalidResponse() })
  await bad.collect(issue.symbol)
  assert.match((await bad.analysis()).questions[0].reason, /해석하지 못했습니다/)
  bad.calls.length = 0
  await bad.collect(issue.symbol)
  assert.deepEqual(bad.calls, [])
  const flaky = await setup(t, memberKrx(), async () => { throw new ProviderError(504, 'PROVIDER_TIMEOUT') })
  await flaky.collect(issue.symbol)
  flaky.calls.length = 0
  await flaky.collect(issue.symbol)
  assert.ok(flaky.calls.includes('fnlttXbrl.xml'))
})
