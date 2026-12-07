// Owner-only Toss market board: index current values and rankings. Pure parsing and labels; no fetching here.
export type TossIndex = { symbol: 'KOSPI' | 'KOSDAQ'; value: number | null; observedAt: string | null }
export type TossRankRow = { rank: number; symbol: string; name: string | null; listedMarket: string | null
  price: number | null; changePercent: number | null; tradingVolume: number | null; tradingAmount: number | null }
export type TossRanking = { rankedAt: string | null; rankings: TossRankRow[] }

// TOP_GAINERS / TOP_LOSERS reject duration=realtime (openapi 1.2.32), so they are requested for one trading day.
export const rankingViews = [
  { key: 'gainers', label: '상승률', type: 'TOP_GAINERS', duration: '1d', basis: '1일 등락률' },
  { key: 'losers', label: '하락률', type: 'TOP_LOSERS', duration: '1d', basis: '1일 등락률' },
  { key: 'turnover', label: '거래대금', type: 'MARKET_TRADING_AMOUNT', duration: 'realtime', basis: '시장 전체 거래대금' },
  { key: 'volume', label: '거래량', type: 'MARKET_TRADING_VOLUME', duration: 'realtime', basis: '시장 전체 거래량' },
] as const
export type RankingView = typeof rankingViews[number]
export const rankingPath = (view: RankingView, count: number) => `/api/v1/toss/rankings?market=KR&type=${view.type}&duration=${view.duration}&count=${count}`

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const numberOrNull = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null
const textOrNull = (value: unknown) => typeof value === 'string' && value.trim() ? value : null
const timeOrNull = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null

export function parseTossIndices(value: unknown): TossIndex[] {
  if (!record(value) || !Array.isArray(value.indicators)) throw new Error('Invalid Toss indicators')
  const rows = value.indicators.flatMap(row => record(row) && (row.symbol === 'KOSPI' || row.symbol === 'KOSDAQ') && numberOrNull(row.value) !== null
    ? [{ symbol: row.symbol, value: numberOrNull(row.value), observedAt: timeOrNull(row.observedAt) } as TossIndex] : [])
  if (!rows.length) throw new Error('Empty Toss indicators')
  return rows
}

export function parseTossRanking(value: unknown): TossRanking {
  if (!record(value) || !Array.isArray(value.rankings)) throw new Error('Invalid Toss rankings')
  return { rankedAt: timeOrNull(value.rankedAt), rankings: value.rankings.flatMap(row => record(row) && typeof row.symbol === 'string' && /^[0-9A-Z]{6}$/.test(row.symbol) && numberOrNull(row.rank) !== null
    ? [{ rank: row.rank as number, symbol: row.symbol, name: textOrNull(row.name), listedMarket: textOrNull(row.listedMarket), price: numberOrNull(row.price),
      changePercent: numberOrNull(row.changePercent), tradingVolume: numberOrNull(row.tradingVolume), tradingAmount: numberOrNull(row.tradingAmount) }] : []) }
}

const kst = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export const kstStamp = (value: string | null) => value ? kst.format(new Date(value)) + ' KST' : '시각 미제공'
