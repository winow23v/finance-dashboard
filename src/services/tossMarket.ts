// Owner-only Toss market board: index current values and rankings. Pure parsing and labels; no fetching here.
export type TossIndexSymbol = 'KOSPI' | 'KOSDAQ' | 'KR_BOND_3Y' | 'KR_BOND_10Y'
// change / changePercent are against the previous trading day's close from Toss daily bars (same provider); null = not available.
export type TossIndex = { symbol: TossIndexSymbol; value: number | null; observedAt: string | null; tradingDate: string | null
  unit: 'point' | 'percent'; previousClose: number | null; previousTradingDate: string | null; change: number | null; changePercent: number | null }
export type KrSessionPhase = 'pre' | 'before-open' | 'regular' | 'after' | 'closed' | 'holiday' | 'unknown'
export type KrSession = { phase: KrSessionPhase; date: string | null; regularStart: string | null; regularEnd: string | null; nextBusinessDay: string | null; previousBusinessDay?: string | null }
export type TossIndices = { indices: TossIndex[]; session: KrSession | null }
export type TossIntraday = { symbol: 'KOSPI' | 'KOSDAQ'; tradingDate: string | null; bars: { time: string; close: number }[] }
export type TossRankRow = { rank: number; symbol: string; name: string | null; listedMarket: string | null
  price: number | null; changePercent: number | null; tradingVolume: number | null; tradingAmount: number | null }
export type TossRanking = { rankedAt: string | null; rankings: TossRankRow[] }

// TOP_GAINERS / TOP_LOSERS reject duration=realtime (openapi 1.2.32), so they are requested for one trading day.
export const rankingViews = [
  { key: 'turnover', label: '거래대금', type: 'MARKET_TRADING_AMOUNT', duration: 'realtime', basis: '시장 전체 거래대금' },
  { key: 'volume', label: '거래량', type: 'MARKET_TRADING_VOLUME', duration: 'realtime', basis: '시장 전체 거래량' },
  { key: 'gainers', label: '상승률', type: 'TOP_GAINERS', duration: '1d', basis: '1일 등락률' },
  { key: 'losers', label: '하락률', type: 'TOP_LOSERS', duration: '1d', basis: '1일 등락률' },
] as const
export type RankingView = typeof rankingViews[number]
export const rankingPath = (view: RankingView, count: number) => `/api/v1/toss/rankings?market=KR&type=${view.type}&duration=${view.duration}&count=${count}`

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const numberOrNull = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null
const textOrNull = (value: unknown) => typeof value === 'string' && value.trim() ? value : null
const timeOrNull = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null

const symbols: TossIndexSymbol[] = ['KOSPI', 'KOSDAQ', 'KR_BOND_3Y', 'KR_BOND_10Y']
const phases: KrSessionPhase[] = ['pre', 'before-open', 'regular', 'after', 'closed', 'holiday', 'unknown']
const dayOrNull = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null
export function parseTossIndices(value: unknown): TossIndices {
  if (!record(value) || !Array.isArray(value.indicators)) throw new Error('Invalid Toss indicators')
  const indices = value.indicators.flatMap(row => record(row) && symbols.includes(row.symbol as TossIndexSymbol) && numberOrNull(row.value) !== null
    ? [{ symbol: row.symbol as TossIndexSymbol, value: numberOrNull(row.value), observedAt: timeOrNull(row.observedAt), tradingDate: dayOrNull(row.tradingDate),
      unit: row.unit === 'percent' || String(row.symbol).startsWith('KR_BOND_') ? 'percent' : 'point', previousClose: numberOrNull(row.previousClose),
      previousTradingDate: dayOrNull(row.previousTradingDate), change: numberOrNull(row.change), changePercent: numberOrNull(row.changePercent) } as TossIndex] : [])
  if (!indices.some(row => row.symbol === 'KOSPI' || row.symbol === 'KOSDAQ')) throw new Error('Empty Toss indicators')
  const raw = record(value.session) ? value.session : null
  const session = raw && phases.includes(raw.phase as KrSessionPhase) ? { phase: raw.phase as KrSessionPhase, date: dayOrNull(raw.date),
    regularStart: timeOrNull(raw.regularStart), regularEnd: timeOrNull(raw.regularEnd), nextBusinessDay: dayOrNull(raw.nextBusinessDay), previousBusinessDay: dayOrNull(raw.previousBusinessDay) } : null
  return { indices, session }
}
export function parseTossIntraday(value: unknown): TossIntraday {
  if (!record(value) || (value.symbol !== 'KOSPI' && value.symbol !== 'KOSDAQ') || !Array.isArray(value.bars)) throw new Error('Invalid Toss intraday')
  return { symbol: value.symbol, tradingDate: dayOrNull(value.tradingDate), bars: value.bars.flatMap(bar => record(bar) && timeOrNull(bar.time) && numberOrNull(bar.close) !== null
    ? [{ time: bar.time as string, close: bar.close as number }] : []) }
}
export const sessionLabel: Record<KrSessionPhase, string> = { pre: '프리마켓', 'before-open': '장 시작 전', regular: '정규장', after: '애프터마켓', closed: '장 마감', holiday: '휴장', unknown: '장 상태 미확인' }
export const indexName: Record<TossIndexSymbol, string> = { KOSPI: 'KOSPI', KOSDAQ: 'KOSDAQ', KR_BOND_3Y: '국고채 3년', KR_BOND_10Y: '국고채 10년' }

export function parseTossRanking(value: unknown): TossRanking {
  if (!record(value) || !Array.isArray(value.rankings)) throw new Error('Invalid Toss rankings')
  return { rankedAt: timeOrNull(value.rankedAt), rankings: value.rankings.flatMap(row => record(row) && typeof row.symbol === 'string' && /^[0-9A-Z]{6}$/.test(row.symbol) && numberOrNull(row.rank) !== null
    ? [{ rank: row.rank as number, symbol: row.symbol, name: textOrNull(row.name), listedMarket: textOrNull(row.listedMarket), price: numberOrNull(row.price),
      changePercent: numberOrNull(row.changePercent), tradingVolume: numberOrNull(row.tradingVolume), tradingAmount: numberOrNull(row.tradingAmount) }] : []) }
}

const kstMoment = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
/** A KRX close is "확정" for its own day; once a later session has closed it is only the previous close. */
export function krxIndexNote(tradingDate: string, lastClosedDay: string,
  /** The KST day whose regular session is running now: a close from before it is already the previous close. */
  tradingNow: string | null = null) {
  return `KRX ${tradingDate.slice(5)} ${tradingDate < (tradingNow ?? lastClosedDay) ? '이전 종가' : '확정'}`
}
// A reading older than this during the regular session is the latest quote, not a live one.
const LIVE_MAX_AGE_MS = 10 * 60_000
/**
 * A Toss index reading is never called confirmed. It is "마감 참고" only when the Toss calendar says that day's regular
 * session is over and the value was observed at or after its end; every other reading is the latest quote with its time.
 */
export function tossIndexNote(reading: { tradingDate: string; observedAt: string | null }, session: KrSession | null | undefined,
  /** The top strip has room for about 14 characters: today's reading shows its time, an older one its day. */
  compact?: { today: string },
  now = Date.now()) {
  const day = reading.tradingDate.slice(5)
  const closed = !!session && session.date === reading.tradingDate && (session.phase === 'after' || session.phase === 'closed')
    && !!reading.observedAt && !!session.regularEnd && Date.parse(reading.observedAt) >= Date.parse(session.regularEnd)
  if (closed) return `토스 ${day} 마감 참고`
  if (!reading.observedAt) return compact ? `토스 최근 ${day}` : `토스 최근 시세 · ${day} (관측 시각 미제공)`
  const part = Object.fromEntries(kstMoment.formatToParts(new Date(reading.observedAt)).map(item => [item.type, item.value]))
  if (session?.phase === 'regular' && session.date === reading.tradingDate && now - Date.parse(reading.observedAt) < LIVE_MAX_AGE_MS)
    return compact ? `토스 장중 ${part.hour}:${part.minute}` : `토스 장중 · ${part.hour}:${part.minute}`
  if (compact) return `토스 최근 ${reading.tradingDate === compact.today ? `${part.hour}:${part.minute}` : day}`
  return `토스 최근 시세 · ${part.month}-${part.day} ${part.hour}:${part.minute}`
}

/** The state of a Toss index reading in the few characters a phone ticker tile has. Provider and full time stay behind ⓘ. */
export function tossIndexShort(reading: { tradingDate: string; observedAt: string | null }, session: KrSession | null | undefined,
  today: string, now = Date.now()) {
  const day = reading.tradingDate.slice(5)
  const note = tossIndexNote(reading, session, { today }, now)
  if (note.endsWith('마감 참고')) return day + ' 마감'
  if (note.startsWith('토스 장중')) return '장중'
  const value = note.replace('토스 최근 ', '')
  return value.includes(':') ? value : day + ' 최근'
}

const kst = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export const kstStamp = (value: string | null) => value ? kst.format(new Date(value)) + ' KST' : '시각 미제공'

export const liveTossPhases: KrSessionPhase[] = ['pre', 'regular', 'after']

/** Toss KOSPI/KOSDAQ value for a session newer than the latest KRX close; null otherwise. A confirmed close of the same
 *  day wins, so every screen shows one figure for that day. */
export function tossIndexFor(data: TossIndices | null | undefined, id: 'kospi' | 'kosdaq', krxTradingDate?: string | null) {
  const row = data?.indices.find(index => index.symbol === id.toUpperCase())
  if (!row || row.value === null || !row.tradingDate) return null
  if (krxTradingDate && row.tradingDate <= krxTradingDate) return null
  return { price: row.value, changePercent: row.changePercent, tradingDate: row.tradingDate, observedAt: row.observedAt ?? null,
    live: !!data?.session && liveTossPhases.includes(data.session.phase) }
}

/** Why the owner's newer index reading is not on screen; null when nothing is wrong or nothing is expected. */
export function tossIndexGap(state: { data: TossIndices | null; failed: boolean } | undefined, id: 'kospi' | 'kosdaq') {
  if (!state) return null
  if (!state.data) return state.failed ? '실시간 조회 실패' : null
  const row = state.data.indices.find(index => index.symbol === id.toUpperCase())
  if (!row || row.value === null) return '실시간 지수 미제공'
  if (!row.tradingDate) return '실시간 관측 시각 미제공'
  return state.failed ? '실시간 조회 실패' : '당일 실시간 값 미수신'
}
