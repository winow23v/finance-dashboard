import { hashSeed, krStocks, lastSession, makeBars, seeded, sessionDates, usStocks } from './sampleApi'

type Json = (body: unknown, status?: number) => Response
const now = () => new Date().toISOString()
const iso = (date: Date) => date.toISOString().slice(0, 10)

const fred = [
  ['FEDFUNDS', '미국 연방기금금리', 4.58, '%', 'monthly', 0.0],
  ['DGS10', '미국 10년물 국채금리', 4.28, '%', 'daily', -0.03],
  ['DGS2', '미국 2년물 국채금리', 4.15, '%', 'daily', -0.02],
  ['CPIAUCSL', '미국 소비자물가지수 (CPI)', 315.6, 'index', 'monthly', 0.4],
  ['PCEPI', '미국 개인소비지출 물가지수 (PCE)', 124.1, 'index', 'monthly', 0.2],
  ['UNRATE', '미국 실업률', 4.1, '%', 'monthly', 0.0],
  ['VIXCLS', 'CBOE 변동성지수 (VIX)', 14.6, 'index', 'daily', -0.4],
  ['BAMLH0A0HYM2', '미국 하이일드 신용스프레드', 2.9, '%', 'daily', 0.01],
  ['NFCI', '시카고 연준 금융환경지수', -0.51, 'index', 'monthly', -0.01],
] as const

function ecosMonthly(seed: string, last: number, step: number) {
  const random = seeded(hashSeed(seed))
  const day = lastSession()
  const rows: { period: string; value: number }[] = []
  let value = last
  for (let index = 0; index < 24; index++) {
    const date = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() - 1 - index, 1))
    rows.unshift({ period: date.toISOString().slice(0, 7), value: Math.round(value * 100) / 100 })
    value -= step * (0.4 + random())
  }
  return rows
}

const filings = (symbol: string) => ['사업보고서 (2025.12)', '분기보고서 (2026.09)', '주요사항보고서(자기주식취득결정)', '반기보고서 (2026.06)', '[기재정정]분기보고서 (2026.03)']
  .map((title, index) => {
    const date = new Date(Date.UTC(2026, 11 - index * 2, 10 - index))
    const rcp = '2026' + String(date.getUTCMonth() + 1).padStart(2, '0') + String(date.getUTCDate()).padStart(2, '0') + String(hashSeed(symbol + index)).padStart(6, '0').slice(-6)
    return { id: rcp, title, filedAt: date.toISOString().slice(0, 10), reportEnd: date.toISOString().slice(0, 7), amended: title.includes('정정'),
      url: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=' + rcp }
  })

export function sampleExtras(route: string, q: URLSearchParams, _method: string, json: Json): Response | undefined {
  if (route === '/api/v1/economy/indicators') return json({ source: { label: 'FRED', simulated: false }, indicators: fred.map(([seriesId, name, value, unit, frequency, change]) => ({
    id: seriesId.toLowerCase(), seriesId, name, value, unit, frequency, observationDate: new Date(lastSession()).toISOString().slice(0, 10), releaseDate: null,
    collectedAt: now(), source: { name: 'FRED', agency: 'Federal Reserve / BLS / CBOE (SAMPLE)', url: `https://fred.stlouisfed.org/series/${seriesId}` },
    stale: false, change, previousObservationDate: sessionDates(3)[0], comparisonPeriod: sessionDates(3)[0], missingReason: null })) })

  if (route === '/api/v1/economy/treasury-yields') {
    const [date, previousDate] = [sessionDates(3)[2], sessionDates(3)[1]]
    return json({ source: { name: 'U.S. Department of the Treasury (SAMPLE)' }, collectedAt: now(),
      rows: ([['2Y', 4.71, 4], ['10Y', 4.9, 6], ['30Y', 5.3, -2]] as const).map(([id, value, changeBp]) => ({ id, value, changeBp, date, previousDate })) })
  }
  if (route === '/api/v1/economy/calendar') {
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
    const rows = ([[3, 'bea', 'US', 'price', '미국 PCE·근원 PCE (개인소득·소비)', true, true], [6, 'census', 'US', 'growth', '미국 소매판매', true, true],
      [9, 'treasury', 'US', 'treasury', '미국채 입찰 · 2년 중기채', false, false], [14, 'bok', 'KR', 'policy', '금통위 기준금리 결정', true, false], [20, 'fed', 'US', 'policy', 'FOMC 금리 결정', true, true]] as const)
      .map(([offset, source, market, category, title, major, timed]) => ({ source, market, category, title, major, localDate: day(offset), at: timed ? day(offset) + 'T13:30:00.000Z' : null }))
    return json({ events: rows, sources: [{ id: 'bea', name: 'U.S. Bureau of Economic Analysis (SAMPLE)', url: '', updatedAt: now(), status: 'ok' }] })
  }
  if (route.startsWith('/api/v1/economy/indicators/')) {
    const rows: Record<string, [string, string, string, number, number][]> = {
      rates: [['DGS30', '미국 30년물 국채금리', '%', 5.3, 0.06], ['T10Y2Y', '장단기 금리차 (10년−2년)', '%p', 0.19, 0.02]],
      prices: [['CPILFESL', '근원 CPI (전년 동월 대비)', '%', 3.1, -0.1], ['PCEPILFE', '근원 PCE 물가 (전년 동월 대비)', '%', 2.9, 0.1]],
      growth: [['A191RL1Q225SBEA', '실질 GDP 성장률 (전기 대비 연율)', '%', 2.4, -0.6], ['PAYEMS', '비농업 고용 증감', '천 명', 142, -18]],
      liquidity: [['WALCL', '연준 총자산', '십억 달러', 6602, -10], ['RRPONTSYD', '역레포 (RRP)', '십억 달러', 38, 4], ['NFCI', '금융환경지수 (시카고 연은, 0보다 높으면 긴축적)', '', -0.51, 0.02]],
    }
    const group = route.split('/').at(-1)!
    return json({ group, missing: 0, indicators: (rows[group] ?? []).map(([seriesId, name, unit, value, change]) => ({ seriesId, name, unit, value, change,
      observationDate: sessionDates(3)[2], previousObservationDate: sessionDates(3)[1], url: `https://fred.stlouisfed.org/series/${seriesId}` })) })
  }

  if (route === '/api/v1/economy/korea') {
    const daily = makeBars('ecosrate', 3.0, 90, 0.0005, 1, false).map(bar => ({ period: bar.tradingDate, value: 3.0 }))
    const stamp = { status: 'published', collectedAt: now(), releaseDate: null }
    const cpi = ecosMonthly('cpi', 116.2, 0.18)
    const unemployment = ecosMonthly('unemp', 2.7, 0.03)
    return json({ indicators: [
      { id: 'base-rate', ...stamp, value: 3.0, unit: '연%', observationDate: daily.at(-1)!.period, history: daily },
      { id: 'cpi', ...stamp, value: cpi.at(-1)!.value, unit: '2020=100', observationPeriod: cpi.at(-1)!.period, history: cpi,
        yearOverYear: { value: 2.1, comparisonPeriod: `${Number(cpi.at(-1)!.period.slice(0, 4)) - 1}${cpi.at(-1)!.period.slice(4)}` } },
      { id: 'unemployment', ...stamp, value: unemployment.at(-1)!.value, unit: '%', observationPeriod: unemployment.at(-1)!.period, history: unemployment },
    ] })
  }

  if (route === '/api/v1/disclosures/kr') {
    const corpCode = q.get('corpCode')
    const text = (q.get('q') ?? '').trim().toLowerCase()
    const companies = krStocks.map((stock, index) => ({ id: String(126380 + index * 977).padStart(8, '0'), name: stock.name, ticker: stock.symbol }))
    if (corpCode) {
      const company = companies.find(item => item.id === corpCode)
      if (!company) return json({ code: 'NOT_FOUND' }, 404)
      const financials = (['revenue', 'operatingIncome', 'netIncome'] as const).flatMap((metric, index) => [2024, 2025].map(year => ({
        metric, statement: 'consolidated', period: 'annual', value: String((index === 0 ? 300_000 : index === 1 ? 32_000 : 26_000) * (year === 2025 ? 1.12 : 1) * 1e8 | 0),
        unit: 'KRW', filingId: filings(company.ticker!)[0].id, year: String(year), basis: 'CFS' })))
      return json({ company, filings: filings(company.ticker!), financials })
    }
    const found = companies.filter(item => !text || item.name.toLowerCase().includes(text) || item.ticker!.includes(text))
    return json({ companies: found, total: found.length })
  }

  if (route === '/api/v1/market/us/overview') {
    const random = seeded(hashSeed('usov' + new Date().toISOString().slice(0, 10)))
    const sectors = [['xlk', '기술', 'XLK'], ['xlf', '금융', 'XLF'], ['xle', '에너지', 'XLE'], ['xlv', '헬스케어', 'XLV'], ['xly', '경기소비재', 'XLY'],
      ['xlp', '필수소비재', 'XLP'], ['xli', '산업재', 'XLI'], ['xlu', '유틸리티', 'XLU'], ['xlc', '커뮤니케이션', 'XLC'], ['xlb', '소재', 'XLB'], ['xlre', '부동산', 'XLRE']]
      .map(([id, name, etf]) => ({ id, name, etf, changePercent: Math.round((random() - 0.45) * 400) / 100, tradingDate: iso(lastSession()) }))
    return json({ source: 'SAMPLE (가상 데이터)', collectedAt: now(),
      sessionData: { premarket: { status: 'unavailable', reason: '프리마켓 시세 공급자 미연동' }, regular: { status: 'available' }, afterhours: { status: 'unavailable', reason: '애프터마켓 시세 공급자 미연동' } },
      vix: { value: 14.6, change: -0.4, changePercent: -2.67, observedAt: now() }, sectors,
      movers: usStocks.slice(0, 6).map(stock => ({ symbol: stock.symbol, name: stock.name, price: stock.price, changePercent: Math.round((random() - 0.45) * 600) / 100, volume: stock.vol })) })
  }

  if (route === '/api/v1/toss/quotes' || route === '/api/v1/toss/stream/latest') {
    // Sample only: a trade on the next weekday after the sample closes, a little above them.
    const next = lastSession()
    do next.setUTCDate(next.getUTCDate() + 1)
    while ([0, 6].includes(next.getUTCDay()))
    // 10:00 KST for Korean symbols, 11:00 New York for US ones, so both fall on that day in their own market.
    const at = (symbol: string) => iso(next) + (/^[0-9]/.test(symbol) ? 'T01:00:00Z' : 'T15:00:00Z')
    const symbols = (q.get('symbols') ?? q.get('watch') ?? '').split(',').filter(Boolean)
    const trades = symbols.flatMap(symbol => {
      const item = [...krStocks, ...usStocks].find(entry => entry.symbol === symbol)
      const price = item && (/^[0-9]/.test(symbol) ? Math.round(item.price * 1.012 / 100) * 100 : Math.round(item.price * 101.2) / 100)
      return price ? [{ symbol, price, observedAt: at(symbol) }] : []
    })
    return json(route.endsWith('latest') ? { stream: { phase: 'connected' }, quotes: trades.map(({ symbol, ...trade }) => ({ symbol, live: true, trade })) }
      : { quotes: trades })
  }

  if (route === '/api/v1/toss/kr/indicators') {
    const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1)
    const prev = iso(lastSession(yesterday))
    const row = (symbol: string, value: number, previousClose: number, unit = 'point') => ({ symbol, value, observedAt: now(), tradingDate: now().slice(0, 10), unit,
      previousClose, previousTradingDate: prev, change: Math.round((value - previousClose) * 1000) / 1000,
      changePercent: unit === 'point' ? Math.round((value - previousClose) / previousClose * 10000) / 100 : null })
    return json({ source: 'SAMPLE', collectedAt: now(), session: { phase: 'regular', date: now().slice(0, 10),
      regularStart: now().slice(0, 10) + 'T00:00:00.000Z', regularEnd: now().slice(0, 10) + 'T06:30:00.000Z', nextBusinessDay: null },
      indicators: [row('KOSPI', 2591.4, 2570.12), row('KOSDAQ', 745.2, 749.9), row('KR_BOND_3Y', 2.835, 2.851, 'percent'), row('KR_BOND_10Y', 3.012, 3.004, 'percent')] })
  }
  {
    const candles = route.match(/^\/api\/v1\/toss\/kr\/indicators\/(KOSPI|KOSDAQ)\/candles$/)
    if (candles) {
      const minute = q.get('interval') !== '1d'
      const random = seeded(hashSeed('idx' + candles[1] + (minute ? 'm' : 'd')))
      const base = candles[1] === 'KOSPI' ? 2570 : 750
      let level = base
      const count = minute ? 240 : 240
      const start = minute ? Date.parse(now().slice(0, 10) + 'T00:00:00Z') : Date.now() - count * 86_400_000 * 1.4
      const bars = Array.from({ length: count }, (_, i) => {
        level = level * (1 + (random() - 0.49) * (minute ? 0.0012 : 0.012))
        const time = new Date(minute ? start + i * 60_000 : start + i * 86_400_000 * 1.4).toISOString()
        return { time, tradingDate: time.slice(0, 10), open: level, high: level, low: level, close: Math.round(level * 100) / 100, volume: null }
      })
      return json({ symbol: candles[1], interval: minute ? '1m' : '1d', source: 'SAMPLE', tradingDate: minute ? now().slice(0, 10) : null, bars })
    }
  }
  if (route === '/api/v1/toss/rankings') {
    const sign = q.get('type') === 'TOP_LOSERS' ? -1 : 1
    return json({ source: 'SAMPLE', rankedAt: now(), rankings: krStocks.slice(0, Number(q.get('count') ?? 20)).map((stock, index) => ({
      rank: index + 1, symbol: stock.symbol, name: stock.name, listedMarket: stock.market, price: stock.price,
      changePercent: sign * (8 - index), tradingVolume: stock.vol, tradingAmount: stock.vol * stock.price })) })
  }
  if (route === '/api/v1/toss/sectors/rankings') return json({ collectedAt: new Date().toISOString(), sectors: ['반도체', '2차전지', '자동차', '바이오', '금융', '조선', '인터넷', '방산', '화장품', '철강']
    .map((name, index) => ({ sectorId: String(index + 1), name, changePercent: [2.1, -1.4, 0.6, 3.2, -0.3, 1.1, -2.6, 0, 0.9, -0.8][index],
      tradingAmount: (10 - index) * 4e11, marketCapitalization: [520, 190, 130, 210, 260, 90, 110, 70, 40, 60][index] * 1e12 })) })
  if (/^\/api\/v1\/toss\/sectors\/[0-9]+\/stocks$/.test(route)) return json({ collectedAt: new Date().toISOString(),
    stocks: krStocks.slice(0, 6).map(stock => ({ symbol: stock.symbol, name: stock.name, tradingAmount: stock.vol * stock.price, marketCapitalization: stock.price * 1e8 })) })
  if (route === '/api/v1/market/watchlist/industries') return json({ items: [
    { market: 'KR', symbol: '005930', system: 'KSIC', code: '264' }, { market: 'KR', symbol: '000660', system: 'KSIC', code: '2611' },
    { market: 'US', symbol: 'AAPL', system: 'SIC', code: '3571', name: 'Electronic Computers' }, { market: 'US', symbol: 'DELL', system: 'SIC', code: '3571', name: 'Electronic Computers' }] })
  if (route === '/api/v1/market/kr/sectors') {
    const random = seeded(hashSeed('krsec' + iso(lastSession())))
    const names = [['반도체', 'KOSPI'], ['자동차', 'KOSPI'], ['금융', 'KOSPI'], ['화학', 'KOSPI'], ['바이오', 'KOSDAQ'], ['2차전지', 'KOSDAQ'], ['IT 서비스', 'KOSDAQ']] as const
    const flow = () => { const foreign = Math.round((random() - 0.5) * 8e11), institution = Math.round((random() - 0.5) * 6e11)
      return { foreign, institution, individual: -(foreign + institution), tradingDate: iso(lastSession()), updatedAt: now(), provisional: false } }
    return json({ source: 'SAMPLE (가상 업종·수급)', tradingDate: iso(lastSession()), collectedAt: now(), sectorBasis: 'toss-top-trading-amount-1d', flows: { KOSPI: flow(), KOSDAQ: { ...flow(), individual: null } },
      sectors: names.map(([name, market]) => ({ name, market, changePercent: Math.round((random() - 0.45) * 500) / 100, turnover: Math.round((0.5 + random() * 4) * 1e12) })) })
  }

  if (route === '/api/v1/trends') {
    const period = q.get('period') ?? '1M', keyword = q.get('keyword') ?? ''
    const count = ({ '1W': 7, '1M': 30, '3M': 90, '1Y': 52 } as Record<string, number>)[period] ?? 30
    const random = seeded(hashSeed('trend' + keyword))
    return json({ source: 'SAMPLE', keyword, period, collectedAt: now(), points: Array.from({ length: count }, (_, i) =>
      ({ at: iso(new Date(Date.now() - (count - 1 - i) * (period === '1Y' ? 7 : 1) * 86_400_000)) + 'T00:00:00+09:00', value: Math.round(40 + random() * 55) })) })
  }

  const flows = route.match(/^\/api\/v1\/market\/kr\/stocks\/([0-9A-Z]{6})\/flows$/)
  if (flows) {
    const random = seeded(hashSeed('flow' + flows[1]))
    const rows = sessionDates(40).map(tradingDate => {
      const foreign = Math.round((random() - 0.5) * 2.4e11), institution = Math.round((random() - 0.5) * 1.8e11)
      return { tradingDate, foreign, institution, individual: -(foreign + institution) }
    })
    return json({ symbol: flows[1], source: 'SAMPLE (가상 투자자별 매매동향)', collectedAt: now(), currency: 'KRW', rows })
  }

  const analysis = route.match(/^\/api\/v1\/financials\/(kr|us)\/([^/]+)\/analysis$/)
  if (analysis) {
    const market = analysis[1].toUpperCase() as 'KR' | 'US'
    const kr = market === 'KR'
    const unit = kr ? 1e8 : 1e6
    const scale = kr ? 3.0e14 : 4.0e11
    const random = seeded(hashSeed('an' + analysis[2]))
    const annual = ['2021', '2022', '2023', '2024', '2025'].map((year, index) => {
      const revenue = Math.round(scale * (1 + index * 0.07 + random() * 0.05) / unit) * unit
      return { year, revenue, operatingIncome: Math.round(revenue * (0.1 + random() * 0.06)), netIncome: Math.round(revenue * (0.07 + random() * 0.05)),
        operatingCashFlow: Math.round(revenue * (0.14 + random() * 0.05)), freeCashFlow: Math.round(revenue * (0.05 + random() * 0.05)) }
    })
    const q = (id: number, title: string, status: 'available' | 'partial' | 'unavailable', summary: string, metrics: { label: string; value: string; note?: string }[], reason?: string) =>
      ({ id, title, status, summary, metrics, ...(reason ? { reason } : {}) })
    const pct = (value: number) => value.toFixed(1) + '%'
    const last = annual.at(-1)!, prev = annual.at(-2)!
    const interim = kr ? { year: '2026', period: 'q3', fiscalEnd: '2026-09-30', scope: 'CFS', trailingReason: null, metrics: ['revenue', 'operatingIncome'].map((id, index) => ({
      id, currency: 'KRW', quarter: String(70e12 / (index * 7 + 1)), yearToDate: String(210e12 / (index * 7 + 1)), yearOverYearPercent: 6.5 - index, trailingTwelveMonths: String(290e12 / (index * 7 + 1)) })) } : undefined
    return json({ interim, annualYear: '2025', symbol: analysis[2], market, currency: kr ? 'KRW' : 'USD', asOf: iso(lastSession()), collectedAt: now(),
      sources: [kr ? { name: 'OPEN DART (SAMPLE)', url: 'https://opendart.fss.or.kr/' } : { name: 'SEC EDGAR (SAMPLE)', url: 'https://www.sec.gov/edgar' }],
      annual,
      ...(kr && { segments: { basis: 'operating-segments', basisLabel: '영업부문(IFRS 8)', scope: 'consolidated', year: '2025', fiscalEnd: '2025-12-31',
        period: { start: '2025-01-01', end: '2025-12-31' }, receiptId: '20260310000001', filedAt: '2026-03-10', shareBase: '표시 부문 매출 합계 대비 (내부거래·조정 전)',
        rows: [{ name: 'SAMPLE A 부문', revenue: 1.75e14, operatingIncome: 1.2e13, sharePercent: 55.0, operatingMarginPercent: 6.9, growthPercent: 4.1 },
          { name: 'SAMPLE B 부문', revenue: 1.11e14, operatingIncome: 1.5e13, sharePercent: 35.0, operatingMarginPercent: 13.5, growthPercent: 22.3 },
          { name: 'SAMPLE C 부문', revenue: 3.2e13, operatingIncome: null, sharePercent: 10.0, operatingMarginPercent: null, growthPercent: null }],
        reconciling: [{ name: '내부거래 조정', revenue: -2.8e13, operatingIncome: null }] } }),
      valuation: { per: 14.2, pbr: 1.3, psr: 1.1, fairLow: kr ? 68000 : 212, fairHigh: kr ? 84000 : 258, price: kr ? 72400 : 236.4,
        ttmPer: 13.1, ttmPsr: 1.05, marketDate: iso(lastSession()),
        basis: '샘플: 동종업종 PER 12~16배 가정 (실제 평가 아님)' },
      questions: [
        q(1, '무엇으로 돈을 버는가?', kr ? 'available' : 'unavailable', kr ? '2025년 사업보고서 연결 기준 영업부문(IFRS 8) 매출입니다 (샘플).' : '사업부문 매출 미제공 (샘플).', []),
        q(2, '성장은 어디서 오는가?', 'available', '매출과 영업이익이 함께 증가하는 구조 (샘플).', [{ label: '매출 성장률', value: pct((last.revenue / prev.revenue - 1) * 100) }, { label: '영업이익 성장률', value: pct((last.operatingIncome / prev.operatingIncome - 1) * 100) }]),
        q(3, '투자한 돈이 성과를 내는가?', 'partial', '자본 대비 수익성 (샘플).', [{ label: 'ROE', value: pct(last.netIncome / last.revenue * 100 * 1.6) }, { label: '영업이익률', value: pct(last.operatingIncome / last.revenue * 100) }, { label: 'ROIC', value: '산출 불가' }], 'ROIC는 영업투하자본·세율 검증 전'),
        q(4, '이익이 현금으로 들어오는가?', 'available', '영업현금흐름이 순이익을 상회합니다 (샘플).', [{ label: '영업CF/순이익', value: (last.operatingCashFlow / last.netIncome).toFixed(2) + '배' }, { label: 'FCF 마진', value: pct(last.freeCashFlow / last.revenue * 100) }]),
        q(5, '성장을 감당할 자금이 있는가?', 'available', '재무 안정성 지표 (샘플).', [{ label: '부채비율', value: '28.4%' }, { label: '유동비율', value: '2.1배' }, { label: '이자보상배율', value: '21.0배' }]),
        q(6, '성과가 주주에게 돌아오는가?', 'partial', '배당과 자사주 (샘플).', [{ label: '배당수익률', value: '2.0%' }, { label: '배당성향', value: '28%' }], '자사주 소각 내역은 공시 원문 확인 필요'),
        q(7, '저평가인가, 적정 가치 범위는?', 'partial', '상대가치 기반 범위 (샘플).', [{ label: 'PER', value: '14.2배' }, { label: 'PBR', value: '1.3배' }, { label: 'PSR', value: '1.1배' }], '업종 비교군 공개 기준 미확정 — 참고용'),
        q(8, '포지션 청산·수급 충격 위험은?', 'unavailable', '투자자 실거래·공매도·신용 데이터가 필요합니다.', [], kr ? '투자자별 포지션·신용잔고 공급원 미확보' : '공매도·보유현황 공급원 미확보'),
      ] })
  }

  if (route === '/api/v1/disclosures/us') {
    const symbol = q.get('symbol') ?? ''
    if (!usStocks.some(stock => stock.symbol === symbol)) return json({ code: 'NOT_FOUND' }, 404)
    const forms = [['10-Q', 'Quarterly report'], ['8-K', 'Current report: results of operations'], ['4', 'Statement of changes in beneficial ownership'], ['10-K', 'Annual report'], ['DEF 14A', 'Proxy statement']]
    return json({ symbol, source: 'SEC EDGAR (SAMPLE)', collectedAt: now(), nextEarnings: iso(new Date(Date.now() + 30 * 86_400_000)),
      filings: forms.map(([form, title], index) => ({ id: `${symbol}-${index}`, form, title, filedAt: iso(new Date(Date.now() - (index * 38 + 3) * 86_400_000)),
        url: 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=' + encodeURIComponent(symbol) })) })
  }
  return undefined
}
