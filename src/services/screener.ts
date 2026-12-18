import { categories, isRisk, signalAge, signalById, signals, stateNames, type ScreenRow, type SignalState, dayFigureDate } from '../../vps-api/signals-provider.mjs'
import { guestPreferences } from '../storage/guestStorage'
import { createRequestCache } from './requestCache'
import { findMarketListing, marketListings } from './marketListings'
import { financialNumber, financialPercent } from './financialNumbers'
import type { MarketSymbol } from '../types/marketSymbol'
import { usePublicData } from './usePublicData'
import { useEffect, useState } from 'react'
import { memberDataEpoch } from './memberTransport'

export { categories, isRisk, signalAge, signalById, signals, stateNames, type ScreenRow, type SignalState }

export type ScreenMarket = 'KR' | 'US'
export type MarketMeta = { status: 'available' | 'stale' | 'failed' | 'unsupported'; tradingDate?: string | null; universe?: number; analyzed?: number
  insufficient?: number; suspended?: number; outdated?: number; undetermined?: Record<string, number>; basisBreak?: number; delayed?: number; failed?: number; estimated?: number; index?: string | null; pendingBoards?: string[] }
type Counts = Record<SignalState, number>
export type ScreenOverview = { computedAt: string; markets: Record<ScreenMarket, MarketMeta>
  summary: Record<ScreenMarket, { symbols: number; hits: number; fresh: number; approach: number; held: number; risk: number
    /** Unique stocks per group; absent until the API that computes it is deployed. */
    unique?: { up: number; down: number; watch: number; fresh?: number; held?: number; risk?: number } }>
  counts: Record<string, Record<ScreenMarket, Counts>>; top: Record<string, Record<ScreenMarket, ScreenRow[]>>; watch: ScreenRow[] }
export type ScreenList = { computedAt: string; total: Record<ScreenMarket, number>; items: ScreenRow[] }

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const rows = (value: unknown) => Array.isArray(value) && value.every(row => object(row) && (row.m === 'KR' || row.m === 'US')
  && typeof row.s === 'string' && typeof row.sig === 'string' && typeof row.st === 'string' && object(row.v))
export function parseOverview(value: unknown): ScreenOverview {
  if (!object(value) || !object(value.markets) || !object(value.summary) || !object(value.counts) || !object(value.top) || !rows(value.watch)) throw new Error('Invalid screener response')
  return value as unknown as ScreenOverview
}
export function parseList(value: unknown): ScreenList {
  if (!object(value) || !object(value.total) || !rows(value.items)) throw new Error('Invalid screener response')
  return value as unknown as ScreenList
}

// The home widget and the screener read the same cached responses; the server recalculates only on new daily data.
const overviewCache = createRequestCache<ScreenOverview>(4, 5 * 60_000)
const listCache = createRequestCache<ScreenList>(12, 5 * 60_000)
export function watchQuery(watchlist: readonly MarketSymbol[]) {
  const keys = [...new Set(watchlist.map(item => item.market + ':' + item.symbol))]
    .filter(key => /^(KR:[0-9A-Z]{6}|US:[A-Z][A-Z0-9-]{0,15})$/.test(key)).sort().slice(0, 100)
  return keys.length ? '?watch=' + encodeURIComponent(keys.join(',')) : ''
}
/** Changes every five minutes, so a screen left open reads again; the previous result stays until the new one arrives. */
function useRefreshTick() {
  const [tick, setTick] = useState(() => Math.floor(Date.now() / 300_000))
  useEffect(() => { const timer = setInterval(() => setTick(Math.floor(Date.now() / 300_000)), 60_000); return () => clearInterval(timer) }, [])
  return tick
}
export function useScreenOverview(enabled: boolean, watchlist: readonly MarketSymbol[]) {
  const result = usePublicData(enabled ? '/api/v1/screener' + watchQuery(watchlist) : undefined, useRefreshTick(), parseOverview, 30_000, true, overviewCache)
  // A star changes the watch query and therefore the URL: keep showing the same member's last result meanwhile.
  const epoch = memberDataEpoch()
  const [last, setLast] = useState<{ epoch: number; result: NonNullable<typeof result> }>()
  if (result?.data && (last?.result.data !== result.data || last.epoch !== epoch)) setLast({ epoch, result })
  return result ?? (enabled && last?.epoch === epoch ? last.result : undefined)
}
export function useScreenList(path: string | undefined) {
  return usePublicData(path, useRefreshTick(), parseList, 30_000, true, listCache)
}

export type MarketFilter = 'all' | ScreenMarket
export const marketFilters: readonly [MarketFilter, string][] = [['all', '전체'], ['KR', '국내'], ['US', '해외']]
export const selectedMarkets = (filter: MarketFilter): ScreenMarket[] => filter === 'all' ? ['KR', 'US'] : [filter]
export const marketName = { KR: '국내', US: '해외' } as const

/** Won and dollar turnover are not comparable: merge each market's own ranking by turns instead. */
export function interleave(lists: ScreenRow[][]): ScreenRow[] {
  const longest = Math.max(0, ...lists.map(list => list.length))
  return Array.from({ length: longest }, (_, index) => lists.flatMap(list => list[index] ? [list[index]] : [])).flat()
}

export const groups: readonly { id: string; name: string; signals: string[] }[] = [
  { id: 'all', name: '전체 신호', signals: signals.map(signal => signal.id) },
  { id: 'trend', name: '추세', signals: ['pullback', 'downtrend-rebound', 'uptrend'] },
  { id: 'box', name: '박스·돌파', signals: ['breakout', 'breakdown', 'squeeze', 'upper-break'] },
  { id: 'reversal', name: '반전', signals: ['fall-rebound', 'low-rebound', 'rsi-recovery'] },
  { id: 'turnover', name: '거래대금', signals: ['volume-up', 'sideways-volume', 'surge'] },
  { id: 'relative', name: '상대강도', signals: ['strong-vs-index', 'weak-vs-index'] },
  { id: 'flow', name: '기관·외국인 수급', signals: ['flow-joint', 'flow-streak'] },
]

export type ScreenPrefs = { market: MarketFilter; view: 'signal' | 'state'; group: string; tab: 'signals' | 'discovery' | 'backtest' }
const prefsKey = 'finance.screener.view'
export function loadPrefs(): ScreenPrefs {
  const value = guestPreferences.load(prefsKey) as Partial<ScreenPrefs> | undefined
  return { market: value?.market === 'KR' || value?.market === 'US' ? value.market : 'all',
    tab: value?.tab === 'discovery' || value?.tab === 'backtest' ? value.tab : 'signals',
    view: value?.view === 'state' ? 'state' : 'signal', group: groups.some(group => group.id === value?.group) ? value!.group! : 'all' }
}
export const savePrefs = (prefs: ScreenPrefs) => { guestPreferences.save(prefsKey, prefs) }

const etfExchange = /^(XL[A-Z]{1,2}|VOO|SCHD)$/
/** The listing a row links to and stars: the member's own watchlist entry first, then the known catalog. */
export function listingOf(row: Pick<ScreenRow, 'm' | 's'> & { src?: string }, watchlist: readonly MarketSymbol[]): MarketSymbol {
  if (row.m === 'KR') return { market: 'KR', exchange: 'XKRX', symbol: row.s }
  return watchlist.find(item => item.market === 'US' && item.symbol === row.s)
    ?? marketListings.find(entry => entry.listing.market === 'US' && entry.listing.symbol === row.s)?.listing
    // Rows from the owner's Toss analysis (`src`) can be any listed stock: no exchange is assumed for them.
    ?? { market: 'US', exchange: row.src ? 'US' : etfExchange.test(row.s) ? 'ARCX' : 'XNAS', symbol: row.s }
}
export const rowName = (row: Pick<ScreenRow, 'm' | 's' | 'n'>) => row.n !== row.s ? row.n
  : findMarketListing(listingOf(row, []))?.name ?? row.n

const signed = (value: unknown, suffix = '%') => typeof value === 'number' ? financialPercent(value, true).replace('%', suffix) : '—'
/** Only the figure that decides the signal. */
export function metricText(row: ScreenRow): string {
  const { sig, v } = row
  const number = (key: string) => typeof v[key] === 'number' ? v[key] as number : null
  switch (sig) {
    case 'pullback': case 'downtrend-rebound': return 'EMA20 대비 ' + signed(v.gap)
    case 'uptrend': return '20일 ' + signed(v.month)
    case 'breakout': return '박스 상단 대비 ' + signed(v.distance)
    case 'breakdown': return '박스 하단 대비 ' + signed(v.distance)
    case 'upper-break': return '상단 밴드 대비 ' + signed(v.distance)
    case 'squeeze': return '밴드 폭 ' + (number('width') === null ? '—' : financialNumber(number('width')!, 2) + '%')
    case 'fall-rebound': return `${dayFigureDate(row)} 등락 ${signed(v.day)}`
    case 'low-rebound': return '20봉 저점 대비 ' + signed(v.distance)
    case 'rsi-recovery': return 'RSI ' + (number('rsi') === null ? '—' : financialNumber(number('rsi')!, 1))
    case 'volume-up': case 'sideways-volume': case 'surge':
      return `거래대금 ${number('ratio') === null ? '—' : financialNumber(number('ratio')!, 1)}배${v.estimated ? '(추정)' : ''}`
    case 'strong-vs-index': case 'weak-vs-index': return '지수 대비 ' + signed(v.excess, '%p') + (number('day') === null ? '' : ` · ${dayFigureDate(row)} 하루 ${signed(v.day, '%p')}`)
    case 'flow-streak': return `외국인 ${number('foreignDays') ?? 0}일 · 기관 ${number('institutionDays') ?? 0}일 연속`
    default: return ''
  }
}
/** When the signal appeared and, separately, the confirmed day it was last evaluated on. */
export function confirmText(row: ScreenRow) {
  const age = signalAge(row)
  if (age === 'approach') return `${row.last} 기준`
  if (age === 'fresh') return `${row.last} 일봉 기준`
  if (age === 'held') return row.first === row.last ? `${row.last} 기준 유지` : `${row.first} 발생 · ${row.last} 기준 유지`
  if (row.st === 'exited') return `${row.first} 발생 · ${row.last}까지 유효`
  return `${row.first} 발생 · ${row.age}거래일 전`
}
export const stateText = (row: ScreenRow) => row.st === 'confirmed' && row.age > 0 ? '과거 확인' : stateNames[row.st]
