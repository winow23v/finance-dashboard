import { formatAnalysisPrice, formatZone, type PriceDisplay } from './analysisPrices.ts'
import type { TechnicalAnalysis } from './technicalAnalysis'

// Rule-based wording over an analysis that already exists. Nothing is calculated again and nothing is predicted:
// every clause is printed only when the matching field of the analysis says so.
export type Briefing = {
  headline: string
  text: string
  tone: 'up' | 'down' | 'mixed' | 'limited'
  rows: [string, string][]
}
const trendWords = { up: '상승 추세', down: '하락 추세', sideways: '뚜렷한 추세 없음', 'turn-up': '상승 전환 후보', 'turn-down': '하락 전환 주의', unavailable: '추세 판단 제한' }

export function buildBriefing(analysis: TechnicalAnalysis, display: PriceDisplay): Briefing {
  const { assessment, indicators, source } = analysis
  if (!assessment || !indicators || assessment.trend === 'unavailable') return {
    headline: '판단 제한', tone: 'limited',
    text: !source.aligned ? '확정 시세와 일봉 기준일이 맞지 않아 추세를 판단하지 않습니다.' : '지표를 계산할 확정 일봉이 부족하거나 검증되지 않아 추세를 판단하지 않습니다.',
    rows: [['추세', '미확보'], ['모멘텀', '미확보'], ['거래량', '미확보'], ['지지·저항', '미확보']],
  }
  const { trend, zones, risks } = assessment
  const { rsi14, macd, volume, ema } = indicators
  const up = trend === 'up' || trend === 'turn-up', down = trend === 'down' || trend === 'turn-down'
  const momentum = rsi14 === null || macd.histogram === null ? null : macd.histogram > 0 && rsi14 > 50 ? 'up' : macd.histogram < 0 && rsi14 < 50 ? 'down' : 'mixed'
  const conflict = up && momentum === 'down' || down && momentum === 'up'
  const ratio = volume.ratio
  const volumeWord = ratio === null ? '거래량 비교 불가' : volume.spike ? '거래량 급증 확인' : ratio > 1 ? '거래량 평균 상회' : '거래량 평균 이하'
  const sentences: string[] = []
  const known = [ema[20], ema[50], ema[100], ema[200]].every(value => value !== null)
  if (known && ema[20]! > ema[50]! && ema[50]! > ema[100]! && ema[100]! > ema[200]!) sentences.push('단기부터 장기까지 지수이동평균(EMA 20·50·100·200)이 상승 배열입니다.')
  else if (known && ema[20]! < ema[50]! && ema[50]! < ema[100]! && ema[100]! < ema[200]!) sentences.push('단기부터 장기까지 지수이동평균(EMA 20·50·100·200)이 하락 배열입니다.')
  else if (known) sentences.push('지수이동평균(EMA 20·50·100·200)의 배열이 엇갈려 있습니다.')
  else sentences.push('장기 지수이동평균을 계산할 이력이 일부 부족합니다.')
  if (conflict) sentences.push('추세와 RSI·MACD의 방향이 서로 달라 한쪽으로 단정하기 어렵습니다.')
  if (ratio !== null) sentences.push(`확정 거래량은 직전 20거래일 평균의 ${ratio.toFixed(2)}배입니다.`)
  if (zones.breakUp) sentences.push('종가가 직전 가격 구간의 상단을 넘었습니다.')
  else if (zones.breakDown) sentences.push('종가가 직전 가격 구간의 하단을 벗어났습니다.')
  const zoneText = (label: string, zone: { low: number; high: number } | undefined) => label + ' ' + (zone ? formatZone(zone, display) : '확인 구간 없음')
  return {
    headline: (conflict ? '혼조' : trendWords[trend]) + ' · ' + volumeWord,
    tone: conflict || trend === 'sideways' ? 'mixed' : up ? 'up' : 'down',
    text: sentences.join(' '),
    rows: [
      ['추세', trendWords[trend]],
      ['모멘텀', momentum === null ? '미확보' : `${momentum === 'up' ? '상방' : momentum === 'down' ? '하방' : '혼조'} · RSI ${rsi14!.toFixed(1)} · MACD 시그널 ${macd.histogram! > 0 ? '위' : macd.histogram! < 0 ? '아래' : '동일'}`],
      ['거래량', ratio === null ? '비교 불가' : `20일 평균의 ${ratio.toFixed(2)}배`],
      ['지지·저항', zones.structureAvailable ? zoneText('지지', zones.support[0]) + ' / ' + zoneText('저항', zones.resistance[0]) : '미확보'],
      ...(ema[20] !== null ? [['EMA 20', formatAnalysisPrice(ema[20], display.unit)] as [string, string]] : []),
      ['위험 요소', risks.length ? risks.join(' · ') : '산출된 조건 중 감지 없음'],
    ],
  }
}
