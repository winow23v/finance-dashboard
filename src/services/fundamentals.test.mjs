import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { calculateFundamentals } from '../../vps-api/fundamental-ratios-provider.mjs'
import { fundamentalInput } from './test-fixtures/fundamentals.mjs'

let server, service, component, transport
const clock = () => Date.parse('2026-11-27T12:00:00Z')
const payload = () => calculateFundamentals(fundamentalInput(), clock)
before(async () => {
  server = await createServer({ configFile: false, envDir: false, server: { middlewareMode: true, ws: false, watch: null } })
  service = await server.ssrLoadModule('/src/services/fundamentals.ts')
  component = await server.ssrLoadModule('/src/components/StockFundamentals.tsx')
  transport = await server.ssrLoadModule('/src/services/memberTransport.ts')
})
after(async () => { await server?.close() })

test('uses the actual existing eight-metric engine contract without reimplementing financial calculations', () => {
  const parsed = service.parseFundamentals(payload(), '005930')
  assert.deepEqual(Object.fromEntries(parsed.metrics.map(metric => [metric.id, service.formatFundamentalValue(metric)])), {
    per: '10배', pbr: '2배', roe: '25%', fcf: '12 원', debtRatio: '35%', revenueGrowth: '20%', operatingMargin: '20%', fcfMargin: '10%',
  })
  // The formulas, dates and sources are inside the shared ⓘ, which renders its content when opened.
  const html = renderToStaticMarkup(createElement(component.FundamentalMetrics, { data: parsed }))
    + parsed.metrics.map(metric => renderToStaticMarkup(createElement(component.MetricBasis, { metric }))).join('')
  assert.equal(html.split('<summary').length, 1, 'no per-tile basis toggles')
  for (const value of ['2025-12-31', '2026-03-28', '2026-11-26T00:00:00Z', '2026-11-27', '연결', '연간', 'TTM·분기 지표 미제공', 'Synthetic test only', '근거 공시', '갱신', '기초·기말 평균 자본']) {
    if (value === '갱신') assert.ok(!html.includes('갱신 지연'))
    else assert.ok(html.includes(value), value)
  }
  assert.equal('trend' in parsed, false, 'do not connect potentially mixed CFS/OFS trend arrays')
})

test('missing data, partial issuer coverage and financial-sector restrictions remain N/A instead of zero', () => {
  const data = fundamentalInput()
  data.market.coverage.status = 'unverified'
  data.financials.mapping.sector = 'financial-insurance'
  const parsed = service.parseFundamentals(calculateFundamentals(data, clock), '005930')
  const metrics = Object.fromEntries(parsed.metrics.map(metric => [metric.id, metric]))
  assert.equal(service.formatFundamentalValue(metrics.per), 'N/A')
  assert.equal(service.formatFundamentalValue(metrics.fcf), 'N/A')
  const html = renderToStaticMarkup(createElement(component.FundamentalMetrics, { data: parsed }))
  assert.ok(html.includes('전체 주식 종류·주식수 범위 미검증'))
  assert.ok(html.includes('금융·보험업에 적용하지 않는 지표'))
  const missing = service.parseFundamentals(calculateFundamentals({ ...data, financials: null }, clock), '005930')
  assert.ok(missing.metrics.every(metric => service.formatFundamentalValue(metric) === 'N/A'))
})

test('retains legitimate zero, negative FCF, expired snapshots and exact large decimal display', () => {
  const data = fundamentalInput()
  data.financials.years[0].snapshotStale = true
  data.financials.years[0].accounts.find(row => row.id === 'operatingIncome').current.value = '0'
  data.financials.years[0].accounts.find(row => row.id === 'operatingCashFlow').current.value = '-5'
  const parsed = service.parseFundamentals(calculateFundamentals(data, clock), '005930')
  const metric = id => parsed.metrics.find(metric => metric.id === id)
  assert.equal(service.formatFundamentalValue(metric('operatingMargin')), '0%')
  assert.equal(service.formatFundamentalValue(metric('fcf')), '-23 원')
  const html = renderToStaticMarkup(createElement(component.FundamentalMetrics, { data: parsed }))
  assert.ok(html.includes('갱신 지연 · 이전 자료'))
  assert.equal(service.formatFundamentalValue({ ...metric('fcf'), value: '9007199254740993123.123456' }), '9,007,199,254,740,993,123.12 원')
  assert.equal(service.formatFundamentalValue({ ...metric('roe'), value: '-0.125' }), '-0.12%')
})

test('rejects mock values, incompatible units, mixed identities, incomplete metrics and unsafe sources', () => {
  for (const mutate of [
    data => { data.mode = 'mock' }, data => { data.metrics[0].status = 'mock' },
    data => { data.mapping.issue.symbol = '005935' }, data => { data.metrics.pop() },
    data => { data.metrics[1] = data.metrics[0] }, data => { data.metrics[0].unit = 'percent' },
    data => { data.metrics[0].value = null }, data => { data.metrics[0].value = 'NaN' },
    data => { data.metrics[0].receipt.filedAt = '2099-01-01' },
    data => { data.metrics[0].sources.financial.url = 'javascript:alert(1)' },
    data => { data.metrics[0].fiscalEnd = '2025-02-31' },
    data => { data.mapping = null }, data => { data.metrics[0].marketDate = '2026-11-26' },
  ]) {
    const data = payload()
    mutate(data)
    assert.throws(() => service.parseFundamentals(data, '005930'), /Invalid fundamentals/)
  }
})

test('nonadmin and guest screens render no ratio section; US and unopened admin screens issue no data request', t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('must not fetch'))
  for (const access of ['member', 'guest']) {
    assert.equal(renderToStaticMarkup(createElement(component.StockFundamentals, { symbol: '005930', market: 'KR', access })), '')
  }
  for (const [market, access, expected] of [
    ['US', 'admin', '미국 종목의 재무비율 데이터는 연결되어 있지 않습니다'], ['KR', 'admin', '지표 보기'],
  ]) {
    const html = renderToStaticMarkup(createElement(component.StockFundamentals, { symbol: '005930', market, access }))
    assert.ok(html.includes(expected), expected)
    assert.ok(!html.includes('Synthetic test only'))
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('only performs authenticated read-only GET and reports admin, sample and disabled-route restrictions separately', async t => {
  const apiBase = 'https://fundamentals.example.invalid'
  // Dev mode resolves relative paths; assert the path without depending on any production environment.
  transport.setMemberSession('synthetic.token.only', 'synthetic-user')
  t.after(() => transport.setMemberSession())
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(payload()))
  const parsed = await service.getFundamentals('005930', new AbortController().signal)
  const [path, options] = fetch.mock.calls[0].arguments
  assert.equal(new URL(path, apiBase).pathname, '/api/v1/financials/kr/005930/fundamentals')
  assert.equal(options.headers.get('Authorization'), 'Bearer synthetic.token.only')
  assert.equal(options.method ?? 'GET', 'GET')
  assert.equal(options.cache, 'no-store')
  assert.equal(parsed.metrics.length, 8)
  for (const [status, code, expected] of [
    [403, 'ADMIN_REQUIRED', '조회할 수 없습니다'], [404, 'DART_FINANCIAL_SAMPLE_NOT_FOUND', '샘플 종목만'],
    [404, 'FST_ERR_NOT_FOUND', '활성화되어 있지'], [429, 'MEMBER_RATE_LIMITED', '한도'],
  ]) {
    fetch.mock.mockImplementation(async () => Response.json({ code }, { status }))
    await assert.rejects(service.getFundamentals('005930', new AbortController().signal), error => service.fundamentalsErrorMessage(error).includes(expected))
  }
  transport.setMemberSession()
})

test('valuation uses the confirmed trading session on weekends and rejects a conflicting response date', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(payload()))
  const parsed = await service.getFundamentals('005930', new AbortController().signal, '2026-11-27')
  assert.equal(new URL(fetch.mock.calls[0].arguments[0], 'https://example.invalid').searchParams.get('asOf'), '2026-11-27')
  assert.equal(parsed.evaluationDate, '2026-11-27')
  await assert.rejects(service.getFundamentals('005930', new AbortController().signal, '2026-11-28'), /evaluation date mismatch/)
  await assert.rejects(service.getFundamentals('005930', new AbortController().signal, '1'), /Invalid fundamental evaluation date/)
})

test('expired market values without a historical number do not claim to display previous data', () => {
  const data = payload()
  data.metrics[0].status = 'stale'
  data.metrics[0].value = null
  data.metrics[0].reason = 'market-date-mismatch'
  const html = renderToStaticMarkup(createElement(component.FundamentalMetrics, { data: service.parseFundamentals(data, '005930') }))
  assert.ok(html.includes('시세와 평가 기준일 불일치'))
  assert.ok(!html.includes('갱신 지연 · 이전 자료'))
  assert.equal(service.formatFundamentalValue({ ...data.metrics[2], value: '-0.001' }), '-0.001%')
})

test('detail loading uses the cached price session for asOf rather than the calendar date', async t => {
  const cache = await server.ssrLoadModule('/src/services/stockHistoryCache.ts')
  cache.invalidateStockHistory('KR', '005930')
  t.after(() => cache.invalidateStockHistory('KR', '005930'))
  const bar = { tradingDate: '2026-11-27', open: 100, high: 101, low: 99, close: 100, volume: 100 }
  const history = { symbol: '005930', name: 'Synthetic only', market: 'KOSPI', source: 'KRX OPEN API', reason: null,
    latestDate: bar.tradingDate, collectedAt: null, stoppedAt: null, stoppedReason: null,
    quote: { price: 100, volume: 100, change: 1, changePercent: 1, tradingDate: bar.tradingDate },
    history: { currency: 'KRW', timeZone: 'Asia/Seoul', adjustment: 'unadjusted', completeness: 'complete', bars: [bar] } }
  const fetch = t.mock.method(globalThis, 'fetch', async path => Response.json(String(path).includes('/history') ? history : payload()))
  const result = await service.getStockFundamentals('005930', new AbortController().signal)
  assert.equal(result.evaluationDate, bar.tradingDate)
  assert.equal(fetch.mock.callCount(), 2)
  assert.ok(String(fetch.mock.calls[1].arguments[0]).endsWith('/fundamentals?asOf=2026-11-27'))
  await Promise.all([service.getStockFundamentals('005930', new AbortController().signal), service.getStockFundamentals('005930', new AbortController().signal)])
  assert.equal(fetch.mock.callCount(), 2, 'price history and the ratio answer are both shared')
  await service.getStockFundamentals('005930', new AbortController().signal, 'retry')
  assert.equal(fetch.mock.callCount(), 3, 'a manual retry reads the ratios again')
  cache.invalidateStockHistory('KR', '005930')
  history.quote = null
  await assert.rejects(service.getStockFundamentals('005930', new AbortController().signal), error =>
    service.fundamentalsErrorMessage(error).includes('확정 시세 기준일'))
  assert.equal(fetch.mock.callCount(), 4, 'no valuation request without a confirmed market date')
})

test('won amounts are shortened for display only', async () => {
  const { compactFundamentalValue, formatFundamentalValue } = service
  const won = value => ({ status: 'success', unit: 'currency', currency: 'KRW', value })
  assert.equal(compactFundamentalValue(won('5720573888')), '57.2억 원')
  assert.equal(compactFundamentalValue(won('1250000000000')), '1.25조 원')
  assert.equal(compactFundamentalValue(won('-999999999999')), '-1조 원')
  assert.equal(compactFundamentalValue(won('9500')), formatFundamentalValue(won('9500')))
  assert.equal(compactFundamentalValue({ status: 'success', unit: 'percent', currency: null, value: '12.3' }), '12.30%')
  assert.equal(compactFundamentalValue({ ...won('5720573888'), currency: 'USD' }), formatFundamentalValue({ ...won('5720573888'), currency: 'USD' }))
})
