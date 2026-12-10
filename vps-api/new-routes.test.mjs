import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildKrAnalysis } from './analysis-provider.mjs'
import { createSecProvider, configureSec } from './edgar-provider.mjs'
import { createUsOverview } from './us-overview-provider.mjs'
import { buildApp } from './server.mjs'

const metric = (id, unit, value, status = 'success', reason = null) => ({ id, unit, value, status, reason })
const fundamentals = {
  evaluationDate: '2026-11-27', calculatedAt: '2026-11-27T12:00:00.000Z',
  metrics: [metric('per', 'multiple', '9.5'), metric('pbr', 'multiple', '1.2'), metric('roe', 'percent', '18.04'),
    metric('fcf', 'currency', null, 'not-calculable', 'duplicate-capex-source'), metric('debtRatio', 'percent', '35'),
    metric('revenueGrowth', 'percent', '20'), metric('operatingMargin', 'percent', '20'), metric('fcfMargin', 'percent', null, 'not-calculable', 'duplicate-capex-source')],
  trend: [{ year: '2025', metrics: [metric('revenue', 'currency', '300000000000000'), metric('operatingIncome', 'currency', '30000000000000'),
    metric('netIncome', 'currency', '25000000000000'), metric('fcf', 'currency', null, 'missing-data', 'account-not-provided')] }],
}

test('KR analysis maps existing calculations, withholds unsupported answers, and invents no valuation range', () => {
  const analysis = buildKrAnalysis(fundamentals, '005930')
  assert.equal(analysis.questions.length, 8)
  const byId = id => analysis.questions.find(question => question.id === id)
  assert.equal(byId(3).metrics.find(row => row.label === 'ROE').value, '18.0%')
  assert.equal(byId(2).status, 'available')
  assert.equal(byId(4).status, 'unavailable')
  assert.match(byId(4).reason, /중복/)
  for (const id of [1, 6, 8]) assert.equal(byId(id).status, 'unavailable')
  assert.deepEqual(analysis.valuation, { per: 9.5, pbr: 1.2, psr: null, ttmPer: null, ttmPsr: null, marketDate: null, reason: null,
    fairLow: null, fairHigh: null, price: null, basis: analysis.valuation.basis })
  assert.deepEqual(analysis.annual, [{ year: '2025', revenue: 3e14, operatingIncome: 3e13, netIncome: 2.5e13, freeCashFlow: null }])
  assert.equal(analysis.segments, undefined)
  assert.match(byId(1).reason, /미수집/)
})

test('question 1 shows filed segment revenue with an explicit share base, growth, and reconciling items kept apart', () => {
  const row = (member, name, revenue, operatingIncome) => ({ member, name, revenue, operatingIncome, decimals: '-6' })
  const segments = { status: 'available', receipt: '20250311001085', filedAt: '2025-03-11', year: '2024', fiscalEnd: '2024-12-31', periods: [
    { start: '2024-01-01', end: '2024-12-31', scope: 'consolidated', basis: 'operating-segments',
      segments: [row('a:Dx', 'DX 부문', 300, 30), row('a:Ds', 'DS 부문', 100, -10)], reconciling: [row('a:Adj', '조정', -50, null)] },
    { start: '2023-01-01', end: '2023-12-31', scope: 'consolidated', basis: 'operating-segments',
      segments: [row('a:Dx', 'DX 부문', 250, 20), row('a:Ds', 'DS 부문', 0, -5)], reconciling: [] }] }
  const analysis = buildKrAnalysis({ ...fundamentals, segments }, '005930')
  const q1 = analysis.questions.find(question => question.id === 1)
  assert.equal(q1.status, 'available')
  assert.match(q1.summary, /연결 기준 영업부문/)
  assert.deepEqual(analysis.segments.rows.map(item => [item.name, item.sharePercent, item.growthPercent, item.operatingMarginPercent]),
    [['DX 부문', 75, 20, 10], ['DS 부문', 25, null, -10]])
  assert.deepEqual(analysis.segments.reconciling, [{ name: '조정', revenue: -50, operatingIncome: null }])
  assert.equal(q1.metrics.at(-1).note, '부문 합계에 더하지 않음')
  for (const status of ['not-provided', 'unreadable']) {
    const none = buildKrAnalysis({ ...fundamentals, segments: { status } }, '005930')
    assert.equal(none.questions[0].status, 'unavailable'); assert.equal(none.segments, undefined)
  }
})

function secFetch(calls) {
  return async url => {
    calls.push(url)
    if (url.endsWith('company_tickers.json')) return Response.json({ 0: { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' } })
    if (url.includes('CIK0000320193')) return Response.json({ filings: { recent: {
      form: ['8-K', 'SC 13G', '10-Q', '4'], accessionNumber: ['0000320193-26-000010', '0000320193-26-000009', '0000320193-26-000008', 'bad'],
      filingDate: ['2026-11-01', '2026-10-20', '2026-10-30', '2026-10-01'], primaryDocument: ['a.htm', 'b.htm', 'q.htm', 'x.htm'],
      primaryDocDescription: ['Results', '', '', ''] } } })
    return new Response('{}', { status: 404 })
  }
}

test('SEC provider returns official links for supported forms only, caches, and requires a contact User-Agent', async () => {
  const calls = []
  const sec = createSecProvider({ userAgent: 'Finance Dashboard ops@example.invalid', fetchImpl: secFetch(calls), minGapMs: 0 })
  const result = await sec.filings('AAPL')
  assert.deepEqual(result.filings.map(filing => filing.form), ['8-K', '10-Q'])
  assert.equal(result.filings[0].url, 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000010/a.htm')
  assert.equal(result.nextEarnings, null)
  await sec.filings('AAPL')
  assert.equal(calls.length, 2)
  await assert.rejects(sec.filings('ZZZZ'), { code: 'SEC_ISSUER_NOT_FOUND' })
  await assert.rejects(sec.filings('aapl'), { code: 'INVALID_US_TICKER' })
  assert.equal(configureSec({ userAgent: undefined }), undefined)
  assert.equal(configureSec({ userAgent: 'no contact' }), undefined)
})

test('US overview reads cached observations only and omits what is not collected', async () => {
  const quote = (changePercent, close = 100) => ({ status: 'available', tradingDate: '2026-11-27', quote: { close, changePercent, volume: 10 } })
  const memberUs = {
    stock: async symbol => symbol === 'XLK' ? quote(1.5) : symbol === 'AAPL' ? quote(-0.5, 236) : { status: 'unavailable', reason: 'not-published' },
    index: async symbol => symbol === '^VIX' ? { status: 'available', price: 14.6, change: -0.4, changePercent: -2.7, observedAt: '2026-11-27T21:00:00Z' } : { status: 'unavailable' },
  }
  const data = await createUsOverview({ memberUs, clock: () => 0 })()
  assert.deepEqual(data.sectors.map(sector => sector.etf), ['XLK'])
  assert.deepEqual(data.movers.map(mover => mover.symbol), ['AAPL'])
  assert.equal(data.vix.value, 14.6)
  assert.equal(data.sessionData.premarket.status, 'unavailable')
  const empty = await createUsOverview({ memberUs: { stock: async () => ({ status: 'unavailable' }) } })()
  assert.equal(empty.vix, null)
  assert.equal(empty.sessionData.regular.status, 'unavailable')
})

test('new market routes require approved membership and report explicit unavailable reasons', async t => {
  const memberUs = { stock: async () => ({ status: 'unavailable', reason: 'not-published' }), index: async () => ({ status: 'unavailable' }) }
  const membership = { verify: token => token === 'a.b.c' ? { id: 'member' } : null, read: () => ({ status: 'approved' }), isAdmin: () => false }
  const app = await buildApp({ logger: false, memberUs, membership })
  t.after(() => app.close())
  const headers = { authorization: 'Bearer a.b.c' }
  for (const url of ['/api/v1/market/kr/sectors', '/api/v1/market/kr/stocks/005930/flows', '/api/v1/market/us/overview', '/api/v1/disclosures/us?symbol=AAPL'])
    assert.equal((await app.inject({ url })).statusCode, 401, url)
  const code = async url => (await app.inject({ url, headers })).json().code
  assert.equal(await code('/api/v1/market/kr/sectors'), 'KRX_SECTORS_UNSUPPORTED')
  assert.equal(await code('/api/v1/market/kr/stocks/005930/flows'), 'INVESTOR_FLOWS_UNSUPPORTED')
  assert.equal(await code('/api/v1/disclosures/us?symbol=AAPL'), 'SEC_NOT_CONFIGURED')
  const overview = await app.inject({ url: '/api/v1/market/us/overview', headers })
  assert.equal(overview.statusCode, 200)
  assert.equal(overview.json().sectors.length, 0)
  assert.equal((await app.inject({ url: '/api/v1/disclosures/us?symbol=bad!', headers })).statusCode, 400)
})

import { createTrendsProvider } from './trends-provider.mjs'
test('trends provider validates the upstream response, caches per day, and the route reports missing configuration', async t => {
  const calls = []
  const fetchImpl = async (url, init) => { calls.push(JSON.parse(init.body)); return Response.json({ results: [{ data: [{ period: '2026-11-01', ratio: 55.5 }, { period: '2026-11-02', ratio: 100 }] }] }) }
  const trends = createTrendsProvider({ id: 'id', secret: 'secret', fetchImpl, clock: () => Date.parse('2026-11-03T00:00:00Z') })
  const first = await trends('반도체', '1M')
  assert.equal(first.points.length, 2)
  assert.equal(calls[0].timeUnit, 'date')
  await trends('반도체', '1M')
  assert.equal(calls.length, 1)
  await assert.rejects(createTrendsProvider({ id: 'a', secret: 'b', fetchImpl: async () => Response.json({ results: [{ data: [{ period: 'x', ratio: 500 }] }] }) })('환율', '1W'), { code: 'TRENDS_INVALID_RESPONSE' })
  await assert.rejects(trends('환율', '1D'), { code: 'UNSUPPORTED_TREND_PERIOD' })
  const membership = { verify: token => token === 'a.b.c' ? { id: 'member' } : null, read: () => ({ status: 'approved' }), isAdmin: () => false }
  const app = await buildApp({ logger: false, membership })
  t.after(() => app.close())
  const headers = { authorization: 'Bearer a.b.c' }
  assert.equal((await app.inject({ url: '/api/v1/trends?keyword=%EB%B0%98%EB%8F%84%EC%B2%B4', headers })).json().code, 'TRENDS_NOT_CONFIGURED')
  assert.equal((await app.inject({ url: '/api/v1/trends?keyword=a%3Bb', headers })).statusCode, 400)
})

import { buildUsAnalysis } from './edgar-financials-provider.mjs'
const fact = (end, val, extra = {}) => ({ end, start: String(Number(end.slice(0, 4)) - 1) + end.slice(4), val, form: '10-K', filed: end.slice(0, 4) + '-12-30', ...extra })
const facts = { facts: { 'us-gaap': {
  Revenues: { units: { USD: [fact('2024-09-28', 1000), fact('2025-09-27', 1200), { ...fact('2025-09-27', 5, { start: '2025-06-28' }), form: '10-Q' }] } },
  OperatingIncomeLoss: { units: { USD: [fact('2025-09-27', 300), fact('2024-09-28', 250)] } },
  NetIncomeLoss: { units: { USD: [fact('2025-09-27', 240), fact('2024-09-28', 200)] } },
  NetCashProvidedByUsedInOperatingActivities: { units: { USD: [fact('2025-09-27', 360)] } },
  PaymentsToAcquirePropertyPlantAndEquipment: { units: { USD: [fact('2025-09-27', 60)] } },
  StockholdersEquity: { units: { USD: [{ end: '2025-09-27', val: 700, form: '10-K', filed: '2025-12-30' }, { end: '2024-09-28', val: 500, form: '10-K', filed: '2024-12-30' }] } },
  Liabilities: { units: { USD: [{ end: '2025-09-27', val: 350, form: '10-K', filed: '2025-12-30' }] } },
} } }

test('US analysis derives ratios only from reported 10-K values and leaves unsupported answers unavailable', () => {
  const analysis = buildUsAnalysis(facts, 'AAPL', new Date('2026-12-07T00:00:00Z'))
  const q = id => analysis.questions.find(item => item.id === id)
  const value = (id, label) => q(id).metrics.find(row => row.label === label).value
  assert.equal(value(2, '매출 성장률'), '20.0%')
  assert.equal(value(2, '영업이익률'), '25.0%')
  assert.equal(value(3, 'ROE'), '40.0%') // 240 / ((700 + 500) / 2)
  assert.equal(value(4, 'FCF'), '$300')
  assert.equal(value(4, 'FCF 마진'), '25.0%')
  assert.equal(value(5, '부채비율'), '50.0%')
  assert.equal(q(6).status, 'unavailable')
  for (const id of [1, 7, 8]) assert.equal(q(id).status, 'unavailable')
  assert.equal(analysis.valuation, null)
  assert.deepEqual(analysis.annual.map(row => row.year), ['2024', '2025'])
  assert.equal(analysis.annual[0].freeCashFlow, null)
  assert.equal(buildUsAnalysis({ facts: {} }, 'X'), null)
})

test('analysis route is admin-only and serves US analysis from SEC facts', async t => {
  let admin = false
  const sec = { companyFacts: async symbol => symbol === 'AAPL' ? facts : { facts: {} } }
  const membership = { verify: token => token === 'a.b.c' ? { id: 'member' } : null, read: () => ({ status: 'approved' }), isAdmin: () => admin }
  const app = await buildApp({ logger: false, membership, sec })
  t.after(() => app.close())
  const headers = { authorization: 'Bearer a.b.c' }
  const get = url => app.inject({ url, headers })
  assert.equal((await get('/api/v1/financials/us/AAPL/analysis')).statusCode, 403)
  admin = true
  const ok = await get('/api/v1/financials/us/AAPL/analysis')
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.json().market, 'US')
  assert.equal((await get('/api/v1/financials/us/ZZZZ/analysis')).json().code, 'SEC_FINANCIALS_NOT_FOUND')
  assert.equal((await get('/api/v1/financials/kr/005930/analysis')).json().code, 'KR_FINANCIALS_UNAVAILABLE')
  assert.equal((await get('/api/v1/financials/kr/BAD/analysis')).statusCode, 400)
})
