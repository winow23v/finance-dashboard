import { riskLabels, stateLabels, strategies, strategyById, type DiscoveryRow, type DiscoveryState, type LongRow } from '../../vps-api/discovery-signals-provider.mjs'
import { createRequestCache } from './requestCache'
import { usePublicData } from './usePublicData'
import { useEffect, useState } from 'react'
import { financialNumber, financialPercent } from './financialNumbers'
import { formatMoney } from './money'

export { riskLabels, stateLabels, strategies, strategyById, type DiscoveryRow, type DiscoveryState }

export type DiscoveryLong = { rows: LongRow[]; total: number; judged: number; insufficient: number; unknownClass: number; excluded: number; minBars: number }
export type DiscoveryMarket = {
  long?: DiscoveryLong
  status: 'available' | 'stale' | 'preparing' | 'failed' | 'unsupported'
  tradingDate?: string; analyzedAt?: string; universe?: number; analyzed?: number; partial?: boolean; pendingDate?: string
  excluded?: Record<string, number>; found?: number; states?: Record<DiscoveryState, number>; counts?: Record<string, number>; rows?: DiscoveryRow[]
  totals?: Record<string, Record<DiscoveryState, number>>
}
export type DiscoveryResult = { markets: Record<'KR' | 'US', DiscoveryMarket> }

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
export function parseDiscovery(value: unknown): DiscoveryResult {
  if (!object(value) || !object(value.markets)) throw new Error('Invalid discovery response')
  for (const key of ['KR', 'US']) {
    const market = value.markets[key]
    if (!object(market) || typeof market.status !== 'string') throw new Error('Invalid discovery response')
    if (market.rows !== undefined && !(Array.isArray(market.rows) && market.rows.every(row => object(row) && typeof row.s === 'string'
      && Array.isArray(row.strategies) && Array.isArray(row.risks) && object(row.values)))) throw new Error('Invalid discovery response')
    const long = market.long
    if (long !== undefined && !(object(long) && Array.isArray(long.rows) && long.rows.every(row => object(row) && typeof row.s === 'string'
      && Array.isArray(row.reasons) && object(row.values) && object(row.breakout)))) throw new Error('Invalid discovery response')
  }
  return value as unknown as DiscoveryResult
}

const cache = createRequestCache<DiscoveryResult>(2, 5 * 60_000)
/** The stored analysis; read again every five minutes while the screen stays open. */
export function useDiscovery(enabled: boolean) {
  const [tick, setTick] = useState(() => Math.floor(Date.now() / 300_000))
  useEffect(() => { const timer = setInterval(() => setTick(Math.floor(Date.now() / 300_000)), 60_000); return () => clearInterval(timer) }, [])
  return usePublicData(enabled ? '/api/v1/discovery' : undefined, tick, parseDiscovery, 30_000, true, cache)
}

export type StrategyFilter = 'all' | string
/** Candidates of one state; with a strategy selected, the state is that strategy's own. */
export function filterRows(rows: readonly DiscoveryRow[], strategy: StrategyFilter, state: DiscoveryState | 'current'): DiscoveryRow[] {
  const wanted = (value: DiscoveryState) => state === 'current' ? value !== 'released' : value === state
  return rows.filter(row => strategy === 'all' ? wanted(row.st) : row.strategies.some(item => item.id === strategy && wanted(item.st)))
}
/** The state and first day a row shows: the stock's own, or the selected strategy's. */
export function shownState(row: DiscoveryRow, strategy: StrategyFilter): { st: DiscoveryState; first: string } {
  return (strategy !== 'all' && row.strategies.find(item => item.id === strategy)) || { st: row.st, first: row.first }
}
/**
 * Strategies named on the row: the ones met now, or for a released stock the ones it used to meet. A selected strategy
 * that was released while the stock still meets another is named alone, so its 해제 is not attached to the others.
 */
export function shownStrategies(row: DiscoveryRow, strategy: StrategyFilter) {
  const released = shownState(row, strategy).st === 'released'
  return row.strategies.filter(item => (item.st === 'released') === released && (!released || row.st === 'released' || item.id === strategy))
}
/** How many stocks match a filter before the server's row cap; null when the response carries no totals. */
export function totalOf(market: DiscoveryMarket, strategy: StrategyFilter, state: DiscoveryState | 'current'): number | null {
  const totals = market.totals?.[strategy]
  if (!totals) return null
  return state === 'current' ? totals.new + totals.kept : totals[state]
}

const price = (value: number, market: 'KR' | 'US') => formatMoney(value, market === 'KR' ? 'KRW' : 'USD')
export const closeText = (row: DiscoveryRow) => price(row.close, row.m)
export const changeText = (row: DiscoveryRow) => financialPercent(row.change, true)
/** One line of measured evidence for the first strategy the row names. */
export function reasonText(row: DiscoveryRow, strategy: StrategyFilter): string {
  if (shownState(row, strategy).st === 'released') return '최근 확정 종가에서 조건을 벗어났습니다'
  const id = strategy !== 'all' ? strategy : shownStrategies(row, strategy)[0]?.id
  const v = row.values, ratio = v.volumeRatio === null ? '—' : financialNumber(v.volumeRatio, 1) + '배'
  switch (id) {
    case 'uptrend': return 'EMA 20 > 50 > 100 정배열'
    case 'reversal': return 'EMA50 상향 돌파 · MACD 양전환'
    case 'pullback': return `상승 추세 유지 · EMA20 대비 ${financialPercent((row.close / v.ema20 - 1) * 100, true)}`
    case 'volume': return `거래량 ${ratio} · 가격 동반 상승`
    case 'breakout': return `60일 고가 대비 ${financialPercent((row.close / v.high60 - 1) * 100, true)} · 거래량 ${ratio}`
    case 'oversold': return `RSI ${financialNumber(v.rsi, 1)}까지 회복 · 가격 반등`
    case 'composite': return shownStrategies(row, strategy).filter(item => item.id !== 'composite').map(item => strategyById(item.id)?.name ?? item.id).join(' + ') + ' 동시 충족'
    default: return ''
  }
}
export function valueLines(row: DiscoveryRow): [string, string][] {
  const v = row.values
  return [['EMA20', price(v.ema20, row.m)], ['EMA50', price(v.ema50, row.m)], ['EMA100', price(v.ema100, row.m)],
    ['RSI(14)', financialNumber(v.rsi, 1)], ['MACD 히스토그램', v.macd === null ? '—' : financialNumber(v.macd, 2)],
    ['거래량 / 20일 평균', v.volumeRatio === null ? '—' : financialNumber(v.volumeRatio, 2) + '배'], ['직전 60일 고가', price(v.high60, row.m)]]
}

const excludedNames: Record<string, string> = { insufficient: '이력 부족', suspended: '거래정지·무거래', delayed: '수집 지연', anomaly: '데이터 이상', undated: '기준일 미확인', fund: 'ETF·ETN' }
export function excludedText(excluded: Record<string, number> | undefined) {
  return Object.entries(excluded ?? {}).filter(([, count]) => count > 0).map(([key, count]) => `${excludedNames[key] ?? key} ${count.toLocaleString('ko-KR')}`).join(' · ')
}
