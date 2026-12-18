// Development/preview only. Loaded exclusively when VITE_DATA_MODE=sample (see memberTransport.ts);
// the dynamic import is dead-code-eliminated from api-mode (production) builds.
// Responses mirror the real /api/v1 shapes so existing parsers and components run unchanged.
import { sampleExtras } from './sampleExtras'
import { samplePortfolio } from './samplePortfolio'
import { sampleJournal, sampleJournalList } from './sampleJournal'
import { sampleChallenge } from './sampleChallenge'
import { sampleOrders } from './sampleOrders'
import { sampleDiscovery, sampleScreener } from './sampleScreener'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

export function seeded(seed: number) {
  let state = seed >>> 0
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32
}
export const hashSeed = (text: string) => [...text].reduce((sum, char) => Math.imul(sum, 31) + char.charCodeAt(0) >>> 0, 7)

const iso = (date: Date) => date.toISOString().slice(0, 10)
export function lastSession(from = new Date()) {
  const day = new Date(Date.UTC(from.getFullYear(), from.getMonth(), from.getDate()))
  while ([0, 6].includes(day.getUTCDay())) day.setUTCDate(day.getUTCDate() - 1)
  return day
}
export function sessionDates(count: number) {
  const dates: string[] = []
  const day = lastSession()
  while (dates.length < count) {
    if (![0, 6].includes(day.getUTCDay())) dates.unshift(iso(day))
    day.setUTCDate(day.getUTCDate() - 1)
  }
  return dates
}

export type Bar = { tradingDate: string; open: number; high: number; low: number; close: number; volume: number; turnover?: number }
export function makeBars(key: string, last: number, count: number, volatility: number, baseVolume: number, integer: boolean): Bar[] {
  const random = seeded(hashSeed(key))
  const dates = sessionDates(count)
  const round = (value: number) => integer ? Math.round(value / (last > 100_000 ? 100 : last > 10_000 ? 50 : 10)) * (last > 100_000 ? 100 : last > 10_000 ? 50 : 10) : Math.round(value * 100) / 100
  // Walk backwards from the final close so the series ends at the sample price.
  const closes = [last]
  for (let index = 1; index < count; index++) closes.unshift(closes[0] / (1 + (random() - 0.48) * volatility))
  return dates.map((tradingDate, index) => {
    const close = round(closes[index])
    const open = round(index ? closes[index - 1] : close * (1 + (random() - 0.5) * volatility))
    const high = round(Math.max(open, close) * (1 + random() * volatility * 0.6))
    const low = round(Math.min(open, close) * (1 - random() * volatility * 0.6))
    const volume = Math.round(baseVolume * (0.6 + random() * 0.9))
    return { tradingDate, open, high, low, close, volume, ...(integer ? { turnover: Math.round(volume * close) } : {}) }
  })
}
const withChange = (bars: Bar[]) => {
  const last = bars.at(-1)!
  const previous = bars.at(-2)!.close
  return { last, change: Math.round((last.close - previous) * 100) / 100, percent: Math.round((last.close - previous) / previous * 10000) / 100 }
}

export const krStocks = [
  { symbol: '005930', name: '삼성전자', english: 'Samsung Electronics', market: 'KOSPI', price: 72400, shares: 5_919_637_922, vol: 14_000_000, vola: 0.014 },
  { symbol: '000660', name: 'SK하이닉스', english: 'SK hynix', market: 'KOSPI', price: 189500, shares: 728_002_365, vol: 3_100_000, vola: 0.022 },
  { symbol: '035420', name: 'NAVER', english: 'NAVER', market: 'KOSPI', price: 214500, shares: 164_263_395, vol: 620_000, vola: 0.018 },
  { symbol: '005380', name: '현대차', english: 'Hyundai Motor', market: 'KOSPI', price: 248000, shares: 209_416_191, vol: 700_000, vola: 0.016 },
  { symbol: '207940', name: '삼성바이오로직스', english: 'Samsung Biologics', market: 'KOSPI', price: 1012000, shares: 71_174_000, vol: 60_000, vola: 0.017 },
  { symbol: '247540', name: '에코프로비엠', english: 'EcoPro BM', market: 'KOSDAQ', price: 142300, shares: 97_805_000, vol: 900_000, vola: 0.03 },
  { symbol: '086520', name: '에코프로', english: 'EcoPro', market: 'KOSDAQ', price: 81200, shares: 267_000_000, vol: 1_800_000, vola: 0.032 },
  { symbol: '196170', name: '알테오젠', english: 'Alteogen', market: 'KOSDAQ', price: 318500, shares: 53_000_000, vol: 420_000, vola: 0.028 },
] as const
// Keep product fixtures out of the company catalog, breadth and stock rankings.
const krListings = [...krStocks,
  { symbol: '0184E0', name: 'SAMPLE 국내 지수 ETF', english: 'Sample Index ETF', market: 'ETF', price: 12500,
    vol: 160000, vola: 0.012, shares: 5000000, sessions: 400,
    details: { nav: 12495, netAssets: 62475000000, indicativeValue: null, indicativeValueAmount: null, underlying: null } },
  { symbol: '580074', name: 'SAMPLE 지수 ETN', english: 'Sample Index ETN', market: 'ETN', price: 7800,
    vol: 1500, vola: 0.018, shares: 2000000, sessions: 60,
    details: { nav: null, netAssets: null, indicativeValue: 7810, indicativeValueAmount: 15620000000, underlying: null } },
] as const
export const usStocks = [
  { symbol: 'AAPL', name: 'Apple', price: 236.4, vol: 52_000_000, vola: 0.014 },
  { symbol: 'MSFT', name: 'Microsoft', price: 438.7, vol: 21_000_000, vola: 0.013 },
  { symbol: 'NVDA', name: 'NVIDIA', price: 141.2, vol: 190_000_000, vola: 0.026 },
  { symbol: 'GOOGL', name: 'Alphabet Class A', price: 174.9, vol: 28_000_000, vola: 0.016 },
  { symbol: 'AMZN', name: 'Amazon', price: 212.3, vol: 38_000_000, vola: 0.017 },
  { symbol: 'DELL', name: 'Dell Technologies', price: 128.6, vol: 6_000_000, vola: 0.024 },
  { symbol: 'V', name: 'Visa', price: 311.8, vol: 6_500_000, vola: 0.011 },
  { symbol: 'BRK-B', name: 'Berkshire Hathaway Class B', price: 468.2, vol: 4_200_000, vola: 0.009 },
  { symbol: 'VOO', name: 'Vanguard S&P 500 ETF', price: 548.9, vol: 5_500_000, vola: 0.009 },
  { symbol: 'SCHD', name: 'Schwab U.S. Dividend Equity ETF', price: 27.8, vol: 9_000_000, vola: 0.008 },
] as const
export const indices = [
  { id: 'kospi', symbol: 'KS11', name: 'KOSPI', market: 'KR', price: 2584.12, vola: 0.008 },
  { id: 'kosdaq', symbol: 'KQ11', name: 'KOSDAQ', market: 'KR', price: 742.55, vola: 0.011 },
  { id: 'dow', symbol: 'DJI', name: 'Dow Jones Industrial Average', market: 'US', price: 44_210.3, vola: 0.007 },
  { id: 'spx', symbol: 'SPX', name: 'S&P 500', market: 'US', price: 6_034.9, vola: 0.008 },
  { id: 'nasdaq', symbol: 'IXIC', name: 'NASDAQ Composite', market: 'US', price: 19_480.6, vola: 0.011 },
] as const

const now = () => new Date().toISOString()
const kr = (stock: typeof krListings[number]) => {
  const bars = makeBars('kr' + stock.symbol, stock.price, 'sessions' in stock ? stock.sessions : 420, stock.vola, stock.vol, true)
  const { last, change, percent } = withChange(bars)
  return { bars, last, change: Math.round(change), percent, tradingDate: last.tradingDate }
}
const krRow = (stock: typeof krStocks[number]) => {
  const { last, percent } = kr(stock)
  return { symbol: stock.symbol, name: stock.name, shortName: stock.name, mapped: true, market: stock.market, price: last.close, changePercent: percent,
    volume: last.volume, turnover: Math.round(last.volume * last.close), marketCap: Math.round(stock.shares * last.close), listedShares: stock.shares }
}

function krxStatus(source = 'KRX OPEN API (SAMPLE)') { return { status: 'available', reason: null, collectedAt: now(), source } }

export function sampleResponse(path: string, method: string, body?: string): Response | undefined {
  const url = new URL(path, 'https://sample.invalid')
  const route = url.pathname
  const q = url.searchParams

  // Preview only: lets a test change last-trade prices while the screen is open (localStorage 'finance-sample-prices' = '{"005930":72800}').
  // They are stamped one day ahead so they count as newer than the sample's confirmed close.
  if (route === '/api/v1/toss/stream/latest') return json({ stream: { phase: 'not-enabled' }, quotes: [] })
  if (route === '/api/v1/toss/quotes') {
    const prices = JSON.parse(localStorage.getItem('finance-sample-prices') ?? '{}') as Record<string, number>
    return json({ quotes: (q.get('symbols') ?? '').split(',').filter(symbol => prices[symbol]).map(symbol => ({
      symbol, price: prices[symbol], observedAt: new Date(Date.now() + 86_400_000).toISOString() })) })
  }
  if (route === '/api/v1/journal' && method === 'GET') return json(sampleJournalList(q))
  if (route.startsWith('/api/v1/journal')) { const result = sampleJournal(route, method, body); if (result) return json(result) }
  if (route.startsWith('/api/v1/challenge')) { const result = sampleChallenge(route, method, body); if (result) return json(result) }
  if (route.startsWith('/api/v1/orders/')) { const result = sampleOrders(route, method, body); if (result) return json(result) }
  if (route.startsWith('/api/v1/portfolio')) { const result = samplePortfolio(route, method, body); if (result) return json(result) }
  if (route === '/api/v1/discovery') return json(sampleDiscovery())
  if (route === '/api/v1/discovery/themes') return json({ status: 'available', themes: [{ name: '샘플 테마', members: krStocks.slice(0, 3).map(stock => stock.symbol),
    median: { 5: 3.1, 10: 4.2, 20: 6.5 }, rising: { 5: 66.7, 10: 66.7 }, relative: { 5: 2.4, 10: 3 }, turnoverChange: 41.5, strong: true }] })
  if (route.startsWith('/api/v1/screener')) { const body = sampleScreener(route, q); if (body) return json(body) }

  if (route === '/api/v1/market/snapshot') return json({ source: { label: 'SAMPLE', simulated: false }, quotes: indices.map(index => {
    // US indices share the series their history route draws, as in production.
    const bars = index.market === 'US' ? makeBars('us' + index.id, index.price, 520, index.vola, 1, false) : makeBars('ix' + index.id, index.price, 60, index.vola, 1, false)
    const { last, change, percent } = withChange(bars)
    return { id: index.id, symbol: index.symbol, name: index.name, market: index.market, status: 'available', price: last.close, change, changePercent: percent,
      observedAt: now(), tradingDate: last.tradingDate, collectedAt: now(), source: 'SAMPLE' }
  }) })

  if (route === '/api/v1/market/kr/overview') {
    const rows = krStocks.map(krRow)
    const byMarket = (market: string) => rows.filter(row => row.market === market)
    const sorted = (key: 'changePercent' | 'volume' | 'turnover', direction: 1 | -1) =>
      [...rows].sort((left, right) => direction * ((right[key] ?? 0) - (left[key] ?? 0))).slice(0, 5)
    return json({ source: 'KRX OPEN API', tradingDate: rows.length ? lastSession().toISOString().slice(0, 10) : null, collectedAt: now(), reason: null,
      leaders: { advances: sorted('changePercent', 1), declines: sorted('changePercent', -1), volume: sorted('volume', 1), turnover: sorted('turnover', 1) },
      tiles: rows, marketTiles: { KOSPI: byMarket('KOSPI'), KOSDAQ: byMarket('KOSDAQ') },
      breadth: Object.fromEntries((['KOSPI', 'KOSDAQ'] as const).map(market => {
        const list = byMarket(market)
        return [market, { traded: list.length, advances: list.filter(row => (row.changePercent ?? 0) > 0).length,
          declines: list.filter(row => (row.changePercent ?? 0) < 0).length, unchanged: list.filter(row => row.changePercent === 0).length,
          unknown: list.filter(row => row.changePercent === null).length,
          turnover: list.reduce((total, row) => total + (row.turnover ?? 0), 0), volume: list.reduce((total, row) => total + row.volume, 0) }]
      })) })
  }

  if (route === '/api/v1/market/kr/stocks') {
    const market = q.get('market') ?? 'KOSPI'
    const text = (q.get('q') ?? '').toLowerCase()
    const symbol = q.get('symbol')
    const items = krListings.filter(stock => stock.market === market && (!symbol || stock.symbol === symbol)
      && (!text || stock.name.toLowerCase().includes(text) || stock.symbol.includes(text) || stock.english.toLowerCase().includes(text)))
      .map(stock => { const { last, change, percent, tradingDate } = kr(stock)
        return { symbol: stock.symbol, name: stock.name, englishName: stock.english, market,
          ...('details' in stock ? { listedOn: null, shareClass: '', product: market, details: stock.details } : { listedOn: '1975-06-11', shareClass: '보통주' }),
          quote: { price: last.close, change, changePercent: percent, volume: last.volume, tradingDate, turnover: Math.round(last.volume * last.close),
            marketCap: Math.round(stock.shares * last.close), listedShares: stock.shares } } })
    return json({ market, listingDate: iso(lastSession()), listings: krxStatus(), trades: { ...krxStatus(), tradingDate: iso(lastSession()) }, items })
  }

  const krHistory = route.match(/^\/api\/v1\/market\/kr\/stocks\/([0-9A-Z]{6})\/history$/)
  if (krHistory) {
    const stock = krListings.find(item => item.symbol === krHistory[1])
    if (!stock) return json({ code: 'KRX_LISTING_NOT_FOUND' }, 404)
    const { bars, last, change, percent, tradingDate } = kr(stock)
    return json({ symbol: stock.symbol, name: stock.name, fullName: stock.english, market: stock.market, source: 'KRX OPEN API', reason: null,
      ...('details' in stock ? { shareClass: '', product: stock.market, details: stock.details } : { shareClass: '보통주' }),
      latestDate: tradingDate, collectedAt: now(), stoppedAt: null, stoppedReason: null,
      quote: { price: last.close, change, changePercent: percent, volume: last.volume, tradingDate, turnover: Math.round(last.volume * last.close),
        marketCap: Math.round(stock.shares * last.close), listedShares: stock.shares },
      history: { currency: 'KRW', timeZone: 'Asia/Seoul', adjustment: 'unadjusted', completeness: 'complete', bars } })
  }

  const krIndex = route.match(/^\/api\/v1\/market\/kr\/indices\/(kospi|kosdaq)\/history$/)
  if (krIndex) {
    const bars = makeBars('krx-index-' + krIndex[1], krIndex[1] === 'kospi' ? 2650 : 840, 520, 0.008, 1, false)
    return json({ id: krIndex[1].toUpperCase(), source: 'KRX OPEN API (SAMPLE)', bars: bars.map(({ tradingDate, open, high, low, close, volume }) => ({ tradingDate, open, high, low, close, volume })) })
  }

  const usHistory = route.match(/^\/api\/v1\/market\/us\/(stocks|indices)\/([^/]+)\/history$/)
  if (usHistory) {
    const id = decodeURIComponent(usHistory[2])
    const index = usHistory[1] === 'indices'
    const base = index ? indices.find(item => item.id === id) : usStocks.find(item => item.symbol === id)
    if (!base) return json({ status: 'unavailable', reason: 'unsupported' })
    const bars = makeBars('us' + id, base.price, 520, base.vola, 'vol' in base ? base.vol : 1, false)
    const { last, change, percent } = withChange(bars)
    return json({ status: 'available', reason: null, source: 'SAMPLE', collectedAt: now(), tradingDate: last.tradingDate, analysisStatus: 'available',
      quote: { ...last, change, changePercent: percent },
      history: { currency: 'USD', timeZone: 'America/New_York', adjustment: index ? 'unadjusted' : 'total-return-adjusted', completeness: 'complete', bars } })
  }

  if (route === '/api/v1/market/reference-quotes') {
    const at = now()
    return json({ asOf: at, groups: [
      { id: 'metals', label: '귀금속 현물', source: 'SAMPLE', status: 'live', collectedAt: at, rows: [
        { symbol: 'XAU', name: '금', price: 3691.92, currency: 'USD', unit: 'troy-oz', observedAt: at }, { symbol: 'XAG', name: '은', price: 43.311, currency: 'USD', unit: 'troy-oz', observedAt: at }] },
      { id: 'crypto', label: '가상자산', source: 'SAMPLE', status: 'live', collectedAt: at, rows: [
        { symbol: 'KRW-BTC', name: '비트코인', price: 130_000_000, changePercent: 1.23, currency: 'KRW', unit: null, observedAt: at }] }] })
  }

  if (route === '/api/v1/fx/latest') {
    const date = iso(lastSession())
    const base = { USD: 1, KRW: 1382.5, JPY: 150.2, EUR: 0.95, CNY: 7.26, GBP: 0.79, CHF: 0.88, AUD: 1.54, CAD: 1.41 } as Record<string, number>
    const table = Object.fromEntries(Object.keys(base).map(from => [from, Object.fromEntries(Object.keys(base).filter(to => to !== from)
      .map(to => [to, base[to] / base[from]]))]))
    const rate = (b: string, quote: string) => ({ base: b, quote, unit: `${quote} / 1 ${b}`, kind: 'reference', rate: base[quote] / base[b], observationDate: date,
      collectedAt: now(), status: 'published_today', calculated: b !== 'EUR' })
    return json({ rates: [rate('USD', 'KRW'), rate('EUR', 'KRW'), rate('USD', 'JPY')],
      reference: { kind: 'reference', observationDate: date, collectedAt: now(), status: 'published_today', rates: table } })
  }
  if (route === '/api/v1/fx/history') {
    const [b, quote, period] = [q.get('base') ?? 'USD', q.get('quote') ?? 'KRW', q.get('period') ?? '1M']
    const count = ({ '1W': 5, '1M': 21, '3M': 63, '1Y': 252 } as Record<string, number>)[period] ?? 21
    const start = ({ 'USD/KRW': 1382.5, 'EUR/KRW': 1455.0, 'USD/JPY': 150.2 } as Record<string, number>)[`${b}/${quote}`] ?? 1
    const points = makeBars(`fx${b}${quote}`, start, count, 0.004, 1, false)
      .map(bar => ({ observationDate: bar.tradingDate, rate: bar.close }))
    return json({ kind: 'reference', calculated: b !== 'EUR', base: b, quote, period, source: { name: 'Frankfurter (SAMPLE)', agency: 'ECB' }, points })
  }

  // localStorage 'finance-sample-admin' = '1' previews the admin screens with fixed sample provider rows.
  const sampleAdmin = typeof localStorage !== 'undefined' && localStorage.getItem('finance-sample-admin') === '1'
  if (route === '/api/v1/session') return json({ userId: 'sample-user', email: 'sample@example.invalid', status: 'approved', admin: sampleAdmin })
  if (route === '/api/v1/admin/providers' && sampleAdmin) {
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()
    const base = { responseMs: 180, httpStatus: 200, errorCode: null, usedCache: false, retries: 0, consecutiveFailures: 0, retryAfterAt: null }
    const onDemand = (ttl: number) => ({ mode: 'on-demand', ttlMs: ttl * 60_000 })
    const accessRow = (provider: string, name: string, exposure: string, redistributionAllowed: unknown, note: string, status = 'active') =>
      ({ provider, name, status, exposure, officialApi: status === 'active', dataAccessScope: 'sample', redistributionAllowed, caching: 'not-stated',
        attribution: '—', rateLimit: '—', termsRef: '', note, mismatch: exposure === 'members' && redistributionAllowed !== true })
    const access = { termsCheckedAt: '2026-12-10', providers: [accessRow('krx', 'KRX OPEN API', 'members', false, 'SAMPLE: 제3자 제공 불가'),
      accessRow('sec', 'SEC EDGAR', 'members', true, 'SAMPLE: 공개 정보'), accessRow('toss', '토스증권 Open API', 'owner', 'unverified', 'SAMPLE: 소유자 전용'),
      accessRow('naver-stock', '네이버 증권 (내부 API)', 'none', 'unverified', 'SAMPLE: 사용 안 함', 'rejected')] }
    return json({ generatedAt: now(), access, alerts: { mode: 'test', events: [] }, providers: [
      { ...base, provider: 'krx', status: 'Healthy', attemptedAt: at(-200), succeededAt: at(-200), observationDate: lastSession().toISOString().slice(0, 10),
        refresh: { mode: 'scheduled' }, nextRefreshAt: at(300), nameMapping: { KOSPI: { mapped: 950, total: 952 }, KOSDAQ: { mapped: 1790, total: 1795 } } },
      { ...base, provider: 'fx', status: 'Healthy', attemptedAt: at(-3), succeededAt: at(-3), observationDate: lastSession().toISOString().slice(0, 10), refresh: onDemand(15), nextRefreshAt: at(12) },
      { ...base, provider: 'ecos', status: 'Restored', attemptedAt: at(-900), succeededAt: at(-900), observationDate: '2026-12-09', refresh: onDemand(5), nextRefreshAt: null },
      { ...base, provider: 'dart', status: 'Healthy', attemptedAt: at(-1), succeededAt: at(-1), observationDate: null, refresh: onDemand(5), nextRefreshAt: at(4) },
      { ...base, provider: 'fred', status: 'Not Yet Collected', attemptedAt: null, succeededAt: null, observationDate: null, responseMs: null, httpStatus: null, refresh: onDemand(5), nextRefreshAt: null },
      { ...base, provider: 'sec', status: 'Rate Limited', attemptedAt: at(-2), succeededAt: at(-2000), observationDate: '2026-12-05', httpStatus: 503,
        errorCode: 'SEC_RATE_LIMITED', consecutiveFailures: 1, retryAfterAt: at(8), refresh: onDemand(10), nextRefreshAt: at(8) },
      { ...base, provider: 'yfinance', status: 'Stale', attemptedAt: at(-60), succeededAt: at(-1500), observationDate: '2026-12-08', usedCache: true,
        refresh: { mode: 'scheduled' }, nextRefreshAt: null, laggingSymbols: [{ symbol: 'AAPL', observationDate: '2026-12-08' }] },
    ] })
  }
  // Fixed sample list (the sample transport has no request body, so additions are not kept).
  const sampleWatch = [['KR', 'XKRX', '005930'], ['KR', 'XKRX', '000660'], ['KR', 'XKRX', '035420'], ['KR', 'XKRX', '373220'], ['US', 'XNAS', 'NVDA'], ['US', 'XNAS', 'AAPL']]
    .map(([market, exchange, symbol]) => ({ market, exchange, symbol }))
  if (route === '/api/v1/watchlist' && method === 'GET') return json({ items: sampleWatch })
  if ((route === '/api/v1/watchlist' && method === 'POST') || (route.startsWith('/api/v1/watchlist/') && method === 'DELETE')) {
    return new Response(null, { status: 204 })
  }
  if (route === '/api/v1/market/watchlist/observations') {
    const day = lastSession().toISOString().slice(0, 10)
    const names: Record<string, [string, string, number, number]> = { '005930': ['SAMPLE 전자', 'KOSPI', 72400, 1.26], '000660': ['SAMPLE 반도체', 'KOSPI', 182000, -0.82],
      '035420': ['SAMPLE 플랫폼', 'KOSPI', 214500, 0.47], '373220': ['SAMPLE 에너지', 'KOSPI', 381000, -1.93] }
    // SAMPLE 20-session closes ending at the sample price.
    const recent = (end: number, seed: number) => ({ from: '2026-11-13', to: day,
      closes: Array.from({ length: 20 }, (_, index) => Math.round(end * (1 + Math.sin((index + seed) / 2.5) * 0.02 - (19 - index) * 0.002) * 100) / 100) })
    return json({ items: sampleWatch.map((listing, position) => {
      if (listing.market === 'US') return { listing, currency: 'USD', recent: recent(listing.symbol === 'NVDA' ? 141.2 : 236.4, position), quote: { price: listing.symbol === 'NVDA' ? 141.2 : 236.4, changePercent: listing.symbol === 'NVDA' ? 2.1 : -0.4, tradingDate: day } }
      const [name, segment, price, changePercent] = names[listing.symbol]
      return { listing, name, segment, currency: 'KRW', recent: recent(price, position), regular: { source: 'KRX OPEN API', collectedAt: now(), reason: null },
        quote: { price, changePercent, tradingDate: day, change: Math.round(price * changePercent / (100 + changePercent)), volume: 1_234_567, turnover: price * 1_234_567 } }
    }) })
  }
  if (route === '/api/v1/companies/kr/profiles' && sampleAdmin) {
    const profile = (symbol: string, areas: [string, number][] | null) => ({ symbol, status: 'available', companyName: 'SAMPLE ' + symbol,
      industry: { code: '264', group: '비금융업', source: 'OPEN DART company.json induty_code' },
      summary: areas ? '주요 사업부문: ' + areas.map(([name, share]) => `${name} ${share.toFixed(1)}%`).join(', ') + ' (2025년 사업보고서 연결, 부문 합계 대비)' : null,
      businessAreas: (areas ?? []).map(([name, sharePercent]) => ({ name, sharePercent })), segmentBasis: areas ? '영업부문(IFRS 8)' : null,
      segmentStatus: areas ? 'available' : 'not-provided', source: { name: 'OPEN DART 사업보고서 XBRL (SAMPLE)', receiptId: '20260310000001', filedAt: '2026-03-10' }, asOf: '2026-03-10' })
    return json({ generatedAt: now(), items: [profile('005930', [['A 부문', 55], ['B 부문', 35], ['C 부문', 10]]), profile('000660', null), { symbol: '373220', status: 'not-collected' }] })
  }
  if (route === '/api/v1/companies/comments' && sampleAdmin) {
    // SAMPLE placeholders only: the real comments live behind the owner-only API, never in the bundle.
    const comment = (market: string, symbol: string, kind: 'company' | 'etf', sourceDate: string | null) => ({ key: market + ':' + symbol, market, symbol, status: 'available', kind,
      sector: 'SAMPLE 업종', themes: ['SAMPLE 테마'], businessSummary: 'SAMPLE 사업부문 A 60%, B 40%',
      aiComment: 'SAMPLE 코멘트입니다. 실제 화면에서는 공시와 자료를 근거로 작성한 한두 문장의 기업 설명과 관찰 요소가 이 자리에 표시됩니다.',
      keyDrivers: [{ text: 'SAMPLE 주력 제품 판매', basis: 'revenue' }, { text: 'SAMPLE 신사업 계획', basis: 'plan' }],
      watchPoints: [{ text: 'SAMPLE 관찰 요소', basis: 'unverified' }, { text: 'SAMPLE 테마 편입', basis: 'theme' }],
      verification: 'web-sources', verificationLabel: 'SAMPLE 검증 수준', sourceReferences: [{ name: 'SAMPLE 자료', url: 'https://example.invalid/sample', accessedAt: '2026-12-10', kind: 'sample' }],
      sourceDate, generatedAt: sourceDate === '2025-03-01' ? '2026-01-05T00:00:00.000Z' : '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z', author: 'SAMPLE' })
    // 005930 is older than its SAMPLE profile filing (shows the refresh flag); 373220 has no comment (shows the handoff list).
    return json({ items: [comment('KR', '005930', 'company', '2025-03-01'), comment('KR', '000660', 'company', '2026-03-20'), comment('KR', '035420', 'company', null),
      comment('US', 'NVDA', 'company', null), comment('US', 'AAPL', 'etf', null)] })
  }
  return sampleExtras(route, q, method, json)
}

export function makeIntraday(currency: 'KRW' | 'USD', interval: number) {
  const random = seeded(hashSeed('intraday' + currency + interval))
  const start = currency === 'KRW' ? 9 * 60 : 9 * 60 + 30
  const length = currency === 'KRW' ? 390 : 390
  let price = currency === 'KRW' ? 72_000 : 236
  return Array.from({ length: Math.floor(length / interval) }, (_, index) => {
    price *= 1 + (random() - 0.5) * 0.002 * Math.sqrt(interval)
    const minute = start + index * interval
    // ISO instants like the Toss candles; the sample session is written in the market's standard offset.
    const clockTime = String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0')
    return { time: `${iso(lastSession())}T${clockTime}:00${currency === 'KRW' ? '+09:00' : '-05:00'}`,
      close: currency === 'KRW' ? Math.round(price / 100) * 100 : Math.round(price * 100) / 100, volume: Math.round(random() * 1e5) }
  })
}
