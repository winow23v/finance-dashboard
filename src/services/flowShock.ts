// Position-unwind / flow-shock diagnosis. Rule based and transparent: every signal reports the measured value,
// the threshold it was compared with and whether enough data existed. No probability or composite score is produced.
// A triggered signal is a risk indication only; it never asserts forced liquidation or margin calls.
export type ShockState = 'normal' | 'watch' | 'caution' | 'danger' | 'unknown'
export type ShockSignal = { id: string; label: string; state: 'ok' | 'triggered' | 'unknown'; value: number | null; unit: string; threshold: string; basis: string; asOf: string | null }
export type ShockInput = {
  bars: { date: string; close: number; volume: number }[]            // oldest first, confirmed daily bars (raw or adjusted, consistent)
  flows: { tradingDate: string; foreign: number; institution: number; status?: 'provisional' | 'confirmed' }[]
  shortSelling?: { tradingDate: string; volumeRate: number | null }[]
  lending?: { tradingDate: string; balanceQuantity: number | null }[]
  credit?: { tradingDate: string; balanceQuantity: number | null }[]
}
const units: Record<string, string> = { 'dual-sell': '일', 'foreign-cum': '주', 'institution-cum': '주', 'volume-drop': '배', 'below-ma20': '%', 'below-ma60': '%',
  'support-break': '%', stretch: '%', drawdown: '%', volatility: '배', 'short-ratio': '%p', 'lending-up': '%', 'credit-up-price-down': '%', 'price-flow-divergence': '주' }
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
const mean = (values: number[]) => values.length ? sum(values) / values.length : null
const pct = (from: number, to: number) => from ? (to - from) / from * 100 : null

export function diagnoseFlowShock(input: ShockInput): { state: ShockState; triggered: number; evaluated: number; signals: ShockSignal[] } {
  const { bars, flows } = input
  const asOfBar = bars.at(-1)?.date ?? null
  const confirmedFlows = flows.filter(row => row.status !== 'provisional')
  const signals: ShockSignal[] = []
  const add = (id: string, label: string, value: number | null, threshold: string, basis: string, asOf: string | null, test: (value: number) => boolean) =>
    signals.push({ id, label, value, unit: units[id] ?? '', threshold, basis, asOf, state: value === null || !Number.isFinite(value) ? 'unknown' : test(value) ? 'triggered' : 'ok' })

  const f5 = confirmedFlows.slice(-5), f20 = confirmedFlows.slice(-20)
  const both = f5.length === 5 ? f5.filter(row => row.foreign < 0 && row.institution < 0).length : null
  add('dual-sell', '외국인·기관 동반 순매도', both, '최근 5거래일 중 3일 이상', '확정 수급 기준(장중 잠정치 제외, 주식 수량)', f5.at(-1)?.tradingDate ?? null, value => value >= 3)
  add('foreign-cum', '외국인 누적 수급 악화', f20.length === 20 ? sum(f20.map(row => row.foreign)) : null, '20거래일 누적 순매도(0 미만)', '확정 수급 합계(주)', f20.at(-1)?.tradingDate ?? null, value => value < 0)
  add('institution-cum', '기관 누적 수급 악화', f20.length === 20 ? sum(f20.map(row => row.institution)) : null, '20거래일 누적 순매도(0 미만)', '확정 수급 합계(주)', f20.at(-1)?.tradingDate ?? null, value => value < 0)

  const last = bars.at(-1), prev = bars.at(-2)
  const volAvg = bars.length >= 21 ? mean(bars.slice(-21, -1).map(bar => bar.volume)) : null
  const dayChange = last && prev ? pct(prev.close, last.close) : null
  const volRatio = last && volAvg ? last.volume / volAvg : null
  add('volume-drop', '거래량 동반 급락', dayChange !== null && volRatio !== null && dayChange <= -3 ? volRatio : dayChange === null || volRatio === null ? null : 0,
    '일간 -3% 이하이면서 거래량이 직전 20일 평균의 1.5배 이상', '확정 일봉 종가·거래량', asOfBar, value => value >= 1.5)

  const ma20 = bars.length >= 20 ? mean(bars.slice(-20).map(bar => bar.close)) : null
  const ma60 = bars.length >= 60 ? mean(bars.slice(-60).map(bar => bar.close)) : null
  add('below-ma20', '20일 이동평균 이탈', last && ma20 ? pct(ma20, last.close) : null, '종가가 SMA20 대비 0% 미만', '단순이동평균 20일', asOfBar, value => value < 0)
  add('below-ma60', '60일 이동평균 이탈', last && ma60 ? pct(ma60, last.close) : null, '종가가 SMA60 대비 0% 미만', '단순이동평균 60일', asOfBar, value => value < 0)
  const low20 = bars.length >= 21 ? Math.min(...bars.slice(-21, -1).map(bar => bar.close)) : null
  add('support-break', '직전 20일 저점 이탈', last && low20 ? pct(low20, last.close) : null, '종가가 직전 20일 종가 최저 대비 0% 미만', '직전 20거래일 종가 최저(당일 제외)', asOfBar, value => value < 0)
  const deviation = last && ma20 ? pct(ma20, last.close) : null
  add('stretch', '이동평균 이격 확대', deviation === null ? null : Math.abs(deviation), 'SMA20 대비 ±15% 이상', '이격률 절댓값', asOfBar, value => value >= 15)
  const peak = bars.length >= 60 ? Math.max(...bars.slice(-60).map(bar => bar.close)) : null
  add('drawdown', '최근 고점 대비 낙폭', last && peak ? pct(peak, last.close) : null, '60일 종가 고점 대비 -15% 이하', '60거래일 종가 최고', asOfBar, value => value <= -15)

  const returns = bars.slice(1).map((bar, index) => pct(bars[index].close, bar.close) ?? 0)
  const sd = (values: number[]) => { const m = mean(values); return m === null ? null : Math.sqrt(sum(values.map(value => (value - m) ** 2)) / values.length) }
  const recentVol = returns.length >= 25 ? sd(returns.slice(-5)) : null, baseVol = returns.length >= 25 ? sd(returns.slice(-25, -5)) : null
  add('volatility', '변동성 급증', recentVol !== null && baseVol ? recentVol / baseVol : null, '최근 5일 수익률 표준편차가 이전 20일의 2배 이상', '일간 수익률 표준편차 비율', asOfBar, value => value >= 2)

  const ss = (input.shortSelling ?? []).filter(row => row.volumeRate !== null)
  const ssNow = mean(ss.slice(-5).map(row => row.volumeRate!)), ssBase = mean(ss.slice(-25, -5).map(row => row.volumeRate!))
  add('short-ratio', '공매도 거래 비중 확대', ss.length >= 25 && ssNow !== null && ssBase ? ssNow - ssBase : null, '최근 5일 평균 비중이 이전 20일 평균보다 2%p 이상 높음', '공매도 거래(잔고 아님)', ss.at(-1)?.tradingDate ?? null, value => value >= 2)
  const lend = (input.lending ?? []).filter(row => row.balanceQuantity !== null)
  add('lending-up', '대차잔고 증가', lend.length >= 21 ? pct(lend.at(-21)!.balanceQuantity!, lend.at(-1)!.balanceQuantity!) : null, '20거래일 전 대비 +10% 이상(공매도 증가로 단정하지 않음)', '대차거래 잔고(주)', lend.at(-1)?.tradingDate ?? null, value => value >= 10)
  const credit = (input.credit ?? []).filter(row => row.balanceQuantity !== null)
  const creditChange = credit.length >= 21 ? pct(credit.at(-21)!.balanceQuantity!, credit.at(-1)!.balanceQuantity!) : null
  const priceChange20 = bars.length >= 21 ? pct(bars.at(-21)!.close, bars.at(-1)!.close) : null
  add('credit-up-price-down', '신용잔고 증가와 주가 하락', creditChange !== null && priceChange20 !== null ? (priceChange20 < 0 ? creditChange : 0) : null, '20거래일간 주가 하락 중 신용잔고 +5% 이상(반대매매 발생으로 단정하지 않음)', '신용융자 잔고(주)', credit.at(-1)?.tradingDate ?? null, value => value >= 5)
  const f10 = confirmedFlows.slice(-10)
  const rise = bars.length >= 11 ? pct(bars.at(-11)!.close, bars.at(-1)!.close) : null
  add('price-flow-divergence', '가격 상승과 수급 약화의 괴리', rise !== null && f10.length === 10 ? (rise > 3 ? sum(f10.map(row => row.foreign + row.institution)) : 0) : null,
    '10거래일 가격 +3% 초과 상승 중 외국인+기관 누적이 순매도', '확정 수급 합계(주)', f10.at(-1)?.tradingDate ?? null, value => value < 0)

  const evaluated = signals.filter(signal => signal.state !== 'unknown').length
  const triggered = signals.filter(signal => signal.state === 'triggered').length
  // Not enough evaluable evidence → unknown rather than a falsely reassuring "normal".
  const state: ShockState = evaluated < 6 ? 'unknown' : triggered >= 7 ? 'danger' : triggered >= 4 ? 'caution' : triggered >= 2 ? 'watch' : 'normal'
  return { state, triggered, evaluated, signals }
}
export const shockStateLabels: Record<ShockState, string> = { normal: '정상', watch: '관찰', caution: '주의', danger: '위험', unknown: '판단 불가' }
