import type { DailyOhlcvBar } from '../types/marketDataProvider'
import type { TechnicalIndicators } from './technicalIndicators'

import { confirmedPivots } from './technicalPivots.ts'
const levelWindows = [20, 60, 120] as const
type Evidence = { price: number; date: string; index: number; label: string; confirmedDate: string | null; pivot: boolean; volumeSpike: boolean }
export type PriceZone = {
  low: number; high: number; date: string; evidence: string[]
  pivots: { date: string; confirmedDate: string }[]; reactions: number; volumeReactions: number; strength: 'single' | 'repeated' | 'recent-repeated'
}

function buildZones(prior: readonly DailyOhlcvBar[], confirmation: readonly DailyOhlcvBar[], atr: number,
  sma: TechnicalIndicators['prior']['sma'], volumeThreshold: number, volumeAvailable: boolean) {
  const evidence: Evidence[] = []
  function add(index: number, price: number, label: string, confirmedDate: string | null = null) {
    const bar = prior[index]
    const earlierVolume = volumeAvailable && confirmedDate && index >= 20
      ? prior.slice(index - 20, index).reduce((sum, row) => sum + row.volume, 0) / 20 : 0
    evidence.push({ index, price, date: bar.tradingDate, label, confirmedDate, pivot: confirmedDate !== null,
      volumeSpike: earlierVolume > 0 && bar.volume / earlierVolume >= volumeThreshold })
  }

  for (const kind of ['high', 'low'] as const) {
    for (const pivot of confirmedPivots(confirmation.map(bar => bar[kind]), kind)) {
      if (pivot.index < prior.length - 120) continue
      add(pivot.index, pivot.value, kind === 'high' ? '확정 스윙 고점' : '확정 스윙 저점',
        confirmation[pivot.confirmedIndex].tradingDate)
    }
  }
  for (const period of levelWindows) {
    const start = prior.length - period
    if (start < 0) continue
    let high = start
    let low = start
    for (let i = start + 1; i < prior.length; i++) {
      if (prior[i].high >= prior[high].high) high = i
      if (prior[i].low <= prior[low].low) low = i
    }
    add(high, prior[high].high, `${period}거래일 고점`)
    add(low, prior[low].low, `${period}거래일 저점`)
  }
  for (const period of [20, 50, 200]) {
    if (sma[period] !== null) add(prior.length - 1, sma[period], `직전 SMA ${period}`)
  }

  const groups: Evidence[][] = []
  const tolerance = atr * 0.5
  for (const point of evidence.sort((a, b) => a.price - b.price)) {
    const group = groups.at(-1)
    if (group && point.price - group[0].price <= tolerance) group.push(point)
    else groups.push([point])
  }
  return groups.map((group): PriceZone => {
    const pivots = [...new Set(group.filter(point => point.pivot).map(point => point.index))]
    const recent = pivots.some(index => prior.length - index <= 20)
    return {
      low: Math.max(0, group[0].price - atr * 0.15), high: group[group.length - 1].price + atr * 0.15,
      date: group.reduce((latest, point) => point.date > latest ? point.date : latest, group[0].date),
      evidence: [...new Set(group.map(point => point.label))], reactions: pivots.length,
      pivots: group.flatMap(point => point.confirmedDate ? [{ date: point.date, confirmedDate: point.confirmedDate }] : []),
      volumeReactions: new Set(group.filter(point => point.volumeSpike).map(point => point.index)).size,
      strength: pivots.length >= 2 ? (recent ? 'recent-repeated' : 'repeated') : 'single',
    }
  })
}

function structure(bars: readonly DailyOhlcvBar[], indicators: TechnicalIndicators) {
  const last = bars.at(-1)
  const previous = bars.at(-2)
  const empty = { structureAvailable: false, support: [], resistance: [], testing: [], breakUp: null, breakDown: null }
  const { atr14: atr, sma } = indicators.prior
  if (!last || !previous || bars.length <= 20 || atr === null || atr <= 0) return empty
  const prior = bars.slice(0, -1)
  const threshold = indicators.volume.spikeThreshold
  const volumeAvailable = indicators.volume.latest !== null
  const zones = buildZones(prior, bars, atr, sma, threshold, volumeAvailable)
  // The breakout baselines cannot incorporate a pivot confirmed on the breakout bar.
  const previousZones = buildZones(prior, prior, atr, sma, threshold, volumeAvailable)
  const historical = (zone: PriceZone) => zone.evidence.some(label => !label.startsWith('직전 SMA'))
  return {
    structureAvailable: true,
    support: zones.filter(zone => zone.high < last.close).reverse().slice(0, 2),
    resistance: zones.filter(zone => zone.low > last.close).slice(0, 2),
    testing: zones.filter(zone => zone.low <= last.close && zone.high >= last.close),
    breakUp: previousZones.filter(zone => historical(zone) && previous.close <= zone.high && last.close > zone.high).at(-1) ?? null,
    breakDown: previousZones.find(zone => historical(zone) && previous.close >= zone.low && last.close < zone.low) ?? null,
  }
}

export function priceStructure(bars: readonly DailyOhlcvBar[]) {
  const window = bars.slice(-120)
  const line = (kind: 'high' | 'low') => {
    const pivots = confirmedPivots(window.map(bar => bar[kind]), kind)
    const [first, second] = pivots.slice(-2)
    if (!second) return null
    const slope = (second.value - first.value) / (second.index - first.index)
    const projected = (index: number) => first.value + slope * (index - first.index)
    const latest = projected(window.length - 1)
    if (latest <= 0) return null
    const tolerance = (first.value + second.value) / 2 * 0.01
    const deviation = Math.max(0, ...window.slice(first.index).map((bar, offset) =>
      (bar[kind] - projected(first.index + offset)) * (kind === 'high' ? 1 : -1)))
    if (deviation > tolerance) return null
    const anchor = (pivot: typeof first) => ({
      index: bars.length - window.length + pivot.index,
      price: pivot.value,
      date: window[pivot.index].tradingDate,
      confirmedDate: window[pivot.confirmedIndex].tradingDate,
    })
    return { from: anchor(first), to: anchor(second), slope, latest, deviation, tolerance,
      touches: pivots.filter(pivot => Math.abs(pivot.value - projected(pivot.index)) <= tolerance).length }
  }
  const upper = line('high')
  const lower = line('low')
  const channel = upper && lower && lower.latest > 0 && upper.latest > lower.latest &&
    Math.sign(upper.slope) === Math.sign(lower.slope)
    && Math.abs(upper.slope - lower.slope) * window.length <= (upper.latest - lower.latest) / 2
    ? { upper: upper.latest, lower: lower.latest, from: window[0].tradingDate, through: window.at(-1)!.tradingDate } : null
  return { upper, lower, channel }

}

type Trend = 'up' | 'down' | 'sideways' | 'turn-up' | 'turn-down' | 'unavailable'
type Entry = 'pullback' | 'breakout' | 'chase' | 'watch' | 'unavailable'

export function assessTechnicalTrend(bars: readonly DailyOhlcvBar[], indicators: TechnicalIndicators) {
  const { sma, ema, dmi, bands, macd, rsi14, atr14, volume, close, tradingDate } = indicators
  const zones = structure(bars, indicators)
  const longUp = sma[50] !== null && sma[200] !== null && sma[50] > sma[200]
  const longDown = sma[50] !== null && sma[200] !== null && sma[50] < sma[200]
  const emaUp = ema[20] !== null && ema[50] !== null && ema[200] !== null && ema[20] > ema[50] && ema[100] !== null && ema[50] > ema[100] && ema[100] > ema[200]
  const emaDown = ema[20] !== null && ema[50] !== null && ema[200] !== null && ema[20] < ema[50] && ema[100] !== null && ema[50] < ema[100] && ema[100] < ema[200]
  const midUp = sma[20] !== null && sma[50] !== null && close > sma[20] && sma[20] > sma[50]
  const midDown = sma[20] !== null && sma[50] !== null && close < sma[20] && sma[20] < sma[50]
  const bullish = dmi.plus !== null && dmi.minus !== null && dmi.plus > dmi.minus
  const bearish = dmi.plus !== null && dmi.minus !== null && dmi.plus < dmi.minus
  const momentumUp = macd.histogram !== null && rsi14 !== null && macd.histogram > 0 && rsi14 > 50
  const momentumDown = macd.histogram !== null && rsi14 !== null && macd.histogram < 0 && rsi14 < 50
  let trend: Trend = 'unavailable'
  if (sma[200] !== null && dmi.adx !== null) {
    if (dmi.adx >= 25 && longUp && emaUp && midUp && bullish) trend = 'up'
    else if (dmi.adx >= 25 && longDown && emaDown && midDown && bearish) trend = 'down'
    else if (dmi.adx >= 20 && !longUp && midUp && bullish && momentumUp) trend = 'turn-up'
    else if (dmi.adx >= 20 && !longDown && midDown && bearish && momentumDown) trend = 'turn-down'
    else trend = 'sideways'
  }

  const extended = sma[20] !== null && atr14 !== null && atr14 > 0
    ? (close - sma[20]) / atr14 : null
  const overheat = rsi14 !== null && rsi14 >= 70
  const aboveBand = bands !== null && close > bands.upper
  const chase = (extended !== null && extended >= 2) || (overheat && aboveBand)
  let entry: Entry = 'watch'
  if (trend === 'unavailable') entry = 'unavailable'
  else if (chase) entry = 'chase'
  else if (zones.breakUp || (trend !== 'down' && trend !== 'turn-down' && zones.resistance[0] && atr14 !== null
    && zones.resistance[0].low - close <= atr14)) entry = 'breakout'
  else if (trend === 'up' || trend === 'turn-up') entry = 'pullback'

  const reasons = [
    (longUp ? 'SMA 50이 SMA 200 위' : longDown ? 'SMA 50이 SMA 200 아래'
      : sma[200] === null ? 'SMA 200 산출 자료 부족' : 'SMA 50과 SMA 200이 같은 수준')
      + (emaUp ? ' · EMA 정배열' : emaDown ? ' · EMA 역배열' : sma[200] === null ? '' : ' · EMA 배열 혼재'),
    midUp ? '종가와 SMA 20이 SMA 50 위' : midDown ? '종가와 SMA 20이 SMA 50 아래' : '종가와 중기 이동평균 방향이 엇갈림',
    dmi.adx === null ? 'ADX 산출 자료 부족' : `ADX ${dmi.adx.toFixed(1)} · ${bullish ? '+DI 우세' : bearish ? '−DI 우세' : 'DI 균형'}`,
    momentumUp ? 'RSI 50 초과 및 MACD 시그널 위' : momentumDown ? 'RSI 50 미만 및 MACD 시그널 아래'
      : macd.histogram === null || rsi14 === null ? '모멘텀 산출 자료 부족' : 'RSI와 MACD의 방향 확인이 제한적',
    volume.ratio === null ? '직전 20거래일 대비 거래량 비교 불가'
      : `확정 거래량이 직전 20거래일 평균의 ${volume.ratio.toFixed(2)}배 · ${volume.spike ? '급증 기준 충족' : '급증 기준 미달'}`,
  ]
  const risks = [
    ...(overheat ? ['RSI 과열 구간'] : []),
    ...(aboveBand ? ['볼린저 상단 초과'] : []),
    ...(extended !== null && extended >= 2 ? ['SMA 20 대비 2 ATR 이상 상승 이격'] : []),
    ...(extended !== null && extended <= -2 ? ['SMA 20 대비 2 ATR 이상 하락 이격'] : []),
    ...(zones.breakDown ? ['직전 가격 구간 하단 종가 이탈'] : []),
  ]
  const invalidation = trend === 'up' || trend === 'turn-up' ? zones.support[0]?.low
    : trend === 'down' || trend === 'turn-down' ? zones.resistance[0]?.high : undefined
  return { tradingDate, trend, entry, reasons, risks, zones, invalidation, priceStructure: priceStructure(bars),
    breakVolumeConfirmed: zones.breakUp || zones.breakDown ? volume.spike : null }
}
