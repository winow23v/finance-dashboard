import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createAnalysisProvider } from './analysis-provider.mjs'
import { createDartFinancialCollector } from './dart-financials-provider.mjs'
import { parseDividends, parseShareCounts, parseTreasury } from './dart-shareholder-provider.mjs'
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

async function setup(t, krx = memberKrx()) {
  const root = await mkdtemp(join(tmpdir(), 'company-analysis-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const calls = []
  const collect = createDartFinancialCollector({ root, issueFor: async () => issue, clock, source: 'fixture',
    catalog: async () => [{ ticker: issue.symbol, id: corpCode, name: '비식별' }], requestCompany: async () => ({ induty_code: '28' }),
    requestRows: async (path, params) => rowsFor(path, params, calls) })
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
