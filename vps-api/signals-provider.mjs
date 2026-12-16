// Screener signal engine: pure functions over confirmed daily bars, shared by the API (calculation) and the
// screens (names and guide), so the guide cannot drift from what is calculated. No I/O, no clock.
// A bar is { date, open, high, low, close, volume, turnover? }, oldest first. Every test at index i reads bars 0..i only.

export const thresholds = Object.freeze({
  emaShort: 20, emaLong: 60, emaMinBars: 120, pullbackPercent: 2, pullbackNearPercent: 3, reboundWindow: 3,
  trendReturnDays: 20, trendReturnPercent: 5, trendNearPercent: 4,
  box: 20, boxNearPercent: 2, boxHoldSessions: 5,
  bollinger: 20, bollingerK: 2, squeezeLookback: 20, squeezePercentile: 0.2, upperNearPercent: 1,
  fallDays: 5, lowWindow: 20, lowDistancePercent: 3,
  rsi: 14, rsiOversold: 30, rsiMinBars: 60,
  turnoverAverage: 20, turnoverUp: 1.5, sidewaysPercent: 1.5, surge: 2, surgeNear: 1.6,
  relativeDays: 20, relativePercent: 3, relativeNearPercent: 2,
  flowStreak: 3, recentSessions: 2,
})
const t = thresholds

export const categories = Object.freeze([
  { id: 'trend', name: '추세' }, { id: 'box', name: '박스·돌파' }, { id: 'reversal', name: '반전' },
  { id: 'activity', name: '가격·거래량·지수' }, { id: 'flow', name: '기관·외국인 수급' },
])

// `states`: which of 접근/확인/유지/이탈 the signal can have. `risk` counts toward 하락·이탈 위험.
const all = ['approach', 'confirmed', 'held', 'exited']
const lasting = ['confirmed', 'held', 'exited']
const event = ['confirmed']
export const signals = Object.freeze([
  { id: 'pullback', category: 'trend', name: '상승 추세 눌림목', states: all,
    summary: '오르던 종목이 20일 평균선 근처까지 내려온 상태',
    formula: '이격률 = (종가 ÷ EMA20 − 1) × 100', window: 'EMA20·EMA60 (일봉 120개 이상)',
    rule: 'EMA20 > EMA60 이고 이격률 절댓값 2% 이하. 접근: 2% 초과 3% 이하', metric: 'EMA20과 종가의 거리(%)',
    caution: '추세가 꺾이는 초입에도 같은 모양이 나옵니다.' },
  { id: 'downtrend-rebound', category: 'trend', name: '하락 추세 속 반등', states: lasting,
    summary: '내리던 종목에서 최근 상승 반전이 나온 상태',
    formula: '상승 반전 = 전일 종가 하락 뒤, 종가가 전일보다 높은 양봉', window: '최근 3개 확정봉',
    rule: 'EMA20 < EMA60 이고 최근 3봉 안에 상승 반전', metric: 'EMA20과 종가의 거리(%)',
    caution: '하락 추세 안의 반등은 짧게 끝날 수 있습니다.' },
  { id: 'uptrend', category: 'trend', name: '상승 추세', states: all,
    summary: '평균선 배열과 최근 한 달 수익률이 모두 오름세',
    formula: '20일 수익률 = (종가 ÷ 20거래일 전 종가 − 1) × 100', window: 'EMA20·EMA60, 20거래일',
    rule: 'EMA20 > EMA60 이고 20일 수익률 5% 이상. 접근: 4% 이상 5% 미만', metric: '20거래일 수익률(%)',
    caution: '이미 많이 오른 뒤일 수 있습니다.' },
  { id: 'breakout', category: 'box', name: '박스권 돌파', states: all,
    summary: '최근 20일 가장 높은 가격을 종가가 넘어섬',
    formula: '기준선 = 평가 봉을 뺀 직전 20봉 최고가', window: '직전 20봉',
    rule: '종가 > 기준선. 유지: 확인 뒤 5거래일 동안 그 기준선 위. 접근: 기준선 아래 2% 이내', metric: '기준선 대비 거리(%)',
    caution: '거래가 적은 돌파는 되돌려지기 쉽습니다.' },
  { id: 'breakdown', category: 'box', name: '박스권 하단 이탈', states: all, risk: true,
    summary: '최근 20일 가장 낮은 가격 아래로 종가가 내려감',
    formula: '기준선 = 평가 봉을 뺀 직전 20봉 최저가', window: '직전 20봉',
    rule: '종가 < 기준선. 유지: 확인 뒤 5거래일 동안 그 기준선 아래. 접근: 기준선 위 2% 이내', metric: '기준선 대비 거리(%)',
    caution: '급락 직후에는 변동이 큽니다.' },
  { id: 'squeeze', category: 'box', name: '볼린저 밴드 수축', states: lasting,
    summary: '가격 변동 폭이 최근 중 유난히 좁아짐',
    formula: '밴드 폭 = (상단 − 하단) ÷ 중심선. 볼린저(20, 2), 모표준편차', window: '밴드 폭 최근 20개',
    rule: '밴드 폭이 최근 20개 관측값의 하위 20% 안(작은 순 4번째 이내)', metric: '밴드 폭(%)',
    caution: '수축은 방향을 알려 주지 않습니다.' },
  { id: 'upper-break', category: 'box', name: '볼린저 상단 돌파', states: all,
    summary: '종가가 볼린저 상단 밴드를 새로 넘어섬',
    formula: '상단 = 20일 단순평균 + 2 × 모표준편차', window: '볼린저(20, 2)',
    rule: '전일 종가 ≤ 전일 상단, 당일 종가 > 당일 상단. 유지: 5거래일 동안 상단 위. 접근: 상단 아래 1% 이내', metric: '상단 대비 거리(%)',
    caution: '강한 추세에서도, 과열에서도 나타납니다.' },
  { id: 'fall-rebound', category: 'reversal', name: '하락 후 반등', states: event,
    summary: '5일 내리 떨어진 뒤 처음 오름',
    formula: '직전 5거래일 종가가 매일 전일보다 낮음', window: '6거래일',
    rule: '5일 연속 하락 뒤 당일 종가 상승', metric: '확인일 수익률(%)',
    caution: '하루 반등만으로 방향이 바뀐 것은 아닙니다.' },
  { id: 'low-rebound', category: 'reversal', name: '저점 근처 반등', states: lasting,
    summary: '최근 저점 바로 위에서 오름',
    formula: '저점 거리 = (종가 ÷ 최근 20봉 최저가 − 1) × 100', window: '최근 20봉(당일 포함)',
    rule: '저점 거리 0~3% 이고 전일 종가 대비 상승', metric: '20봉 저점 대비 거리(%)',
    caution: '저점이 다시 깨질 수 있습니다.' },
  { id: 'rsi-recovery', category: 'reversal', name: 'RSI 과매도 회복', states: ['approach', 'confirmed'],
    summary: '과하게 팔린 구간에서 벗어남',
    formula: 'RSI(14), Wilder 평활', window: 'RSI 14 (일봉 60개 이상)',
    rule: '전일 RSI ≤ 30, 당일 RSI > 30. 접근: 당일 RSI ≤ 30', metric: 'RSI',
    caution: '강한 하락 중에는 과매도가 오래 이어집니다.' },
  { id: 'volume-up', category: 'activity', name: '거래 동반 상승', states: event,
    summary: '평소보다 거래가 늘며 오름',
    formula: '배수 = 당일 거래대금 ÷ 직전 20거래일 평균 거래대금(당일 제외)', window: '21거래일',
    rule: '배수 1.5 이상이고 당일 수익률 양수', metric: '거래대금 배수',
    caution: '거래대금이 추정치(종가×거래량)인 시장은 그렇게 표시합니다.' },
  { id: 'sideways-volume', category: 'activity', name: '횡보 속 거래 증가', states: event,
    summary: '가격은 제자리인데 거래가 늘어남',
    formula: '배수 = 당일 거래대금 ÷ 직전 20거래일 평균(당일 제외)', window: '21거래일',
    rule: '당일 수익률 절댓값 1.5% 이하이고 배수 1.5 이상', metric: '거래대금 배수',
    caution: '매수와 매도 중 어느 쪽인지는 알 수 없습니다.' },
  { id: 'surge', category: 'activity', name: '거래대금 급증', states: ['approach', 'confirmed'],
    summary: '거래대금이 평소의 두 배 이상',
    formula: '배수 = 당일 거래대금 ÷ 직전 20거래일 평균(당일 제외)', window: '21거래일',
    rule: '배수 2.0 이상. 접근: 1.6 이상 2.0 미만', metric: '거래대금 배수',
    caution: '공시·뉴스 등 일회성 사건일 수 있습니다.' },
  { id: 'strong-vs-index', category: 'activity', name: '지수 대비 강세', states: all,
    summary: '한 달 동안 시장보다 더 오름',
    formula: '초과수익률 = 종목 20거래일 수익률 − 기준 지수 같은 기간 수익률', window: '20거래일 (국내 KOSPI, 미국 S&P 500)',
    rule: '초과수익률 3%p 이상. 접근: 2%p 이상 3%p 미만', metric: '지수 대비 초과수익률(%p)',
    caution: '지수가 크게 내리면 덜 내린 종목도 강세로 잡힙니다.' },
  { id: 'weak-vs-index', category: 'activity', name: '지수 대비 약세', states: all, risk: true,
    summary: '한 달 동안 시장보다 뒤처짐',
    formula: '초과수익률 = 종목 20거래일 수익률 − 기준 지수 같은 기간 수익률', window: '20거래일 (국내 KOSPI, 미국 S&P 500)',
    rule: '초과수익률 −3%p 이하. 접근: −3%p 초과 −2%p 이하', metric: '지수 대비 초과수익률(%p)',
    caution: '업종 전체가 쉬는 중일 수 있습니다.' },
  { id: 'flow-joint', category: 'flow', name: '외국인·기관 동반 순매수', states: lasting,
    summary: '같은 날 외국인과 기관이 모두 순매수',
    formula: '동일 확정 거래일의 외국인 순매수와 기관 순매수', window: '1거래일',
    rule: '두 값이 모두 양수', metric: '외국인·기관 순매수',
    caution: '개별 종목 수급 자료가 있을 때만 판정합니다.' },
  { id: 'flow-streak', category: 'flow', name: '연속 순매수', states: lasting,
    summary: '외국인 또는 기관이 며칠째 순매수',
    formula: '투자자별로 순매수가 양수인 연속 거래일 수', window: '3거래일 이상',
    rule: '외국인 또는 기관의 연속 일수 3 이상. 거래일이 빠지면 거기서 끊음', metric: '연속 순매수 일수',
    caution: '개별 종목 수급 자료가 있을 때만 판정합니다.' },
])
export const signalById = id => signals.find(signal => signal.id === id)
export const stateNames = Object.freeze({ approach: '접근', confirmed: '확인', held: '유지', exited: '이탈' })

const round = value => Math.round(value * 100) / 100
const change = (from, to) => (to / from - 1) * 100

/** EMA seeded with the simple average of the first `period` values; null before that. */
export function ema(values, period) {
  const out = new Array(values.length).fill(null)
  if (values.length < period) return out
  let value = values.slice(0, period).reduce((sum, item) => sum + item, 0) / period
  out[period - 1] = value
  const alpha = 2 / (period + 1)
  for (let i = period; i < values.length; i++) out[i] = value += alpha * (values[i] - value)
  return out
}

/** Wilder RSI: simple averages of the first `period` moves, then smoothed by 1/period. */
export function rsi(values, period = t.rsi) {
  const out = new Array(values.length).fill(null)
  let gain = 0, loss = 0
  for (let i = 1; i < values.length; i++) {
    const move = values[i] - values[i - 1]
    const up = move > 0 ? move : 0, down = move < 0 ? -move : 0
    if (i <= period) { gain += up / period; loss += down / period } else {
      gain += (up - gain) / period
      loss += (down - loss) / period
    }
    if (i >= period) out[i] = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss)
  }
  return out
}

/** Bollinger bands on the simple average with the population standard deviation. */
export function bollinger(values, period = t.bollinger, k = t.bollingerK) {
  return values.map((_, i) => {
    if (i < period - 1) return null
    let mean = 0
    for (let j = i - period + 1; j <= i; j++) mean += values[j]
    mean /= period
    let variance = 0
    for (let j = i - period + 1; j <= i; j++) variance += (values[j] - mean) ** 2
    const band = k * Math.sqrt(variance / period)
    return { middle: mean, upper: mean + band, lower: mean - band, width: mean ? 2 * band / mean : null }
  })
}

// A test answers { on, near?, v } for bar i, or null when the history cannot decide.
function builders(bars, context) {
  const closes = bars.map(bar => bar.close)
  const short = ema(closes, t.emaShort), long = ema(closes, t.emaLong)
  const strength = rsi(closes), bands = bollinger(closes)
  const trend = i => i >= t.emaMinBars - 1 ? { up: short[i] > long[i], down: short[i] < long[i], gap: change(short[i], closes[i]) } : null
  const ret = (i, days) => i >= days ? change(closes[i - days], closes[i]) : null
  const high = i => i >= t.box ? Math.max(...bars.slice(i - t.box, i).map(bar => bar.high)) : null
  const low = i => i >= t.box ? Math.min(...bars.slice(i - t.box, i).map(bar => bar.low)) : null
  // One basis for the average and the day: the reported turnover, or close × volume for all of them. Chosen from the
  // judged bar's own window, so a later bar never changes an earlier judgment.
  const ratio = i => {
    if (i < t.turnoverAverage) return null
    const actual = bars.slice(i - t.turnoverAverage, i + 1).every(bar => Number.isFinite(bar.turnover))
    const money = j => actual ? bars[j].turnover : bars[j].close * bars[j].volume
    let sum = 0
    for (let j = i - t.turnoverAverage; j < i; j++) sum += money(j)
    return sum > 0 && Number.isFinite(money(i)) ? { value: money(i) / (sum / t.turnoverAverage), actual } : null
  }
  const excess = (i, days) => {
    const from = bars[i - days] && context.index?.get(bars[i - days].date), to = context.index?.get(bars[i].date)
    return from > 0 && to > 0 ? ret(i, days) - change(from, to) : null
  }
  const reversal = i => i >= 2 && closes[i - 1] < closes[i - 2] && closes[i] > closes[i - 1] && bars[i].close > bars[i].open
  const up = i => i >= 1 && closes[i] > closes[i - 1]
  const relative = sign => i => {
    const value = excess(i, t.relativeDays)
    if (value === null) return null
    const signed = value * sign
    return { on: signed >= t.relativePercent, near: signed >= t.relativeNearPercent && signed < t.relativePercent,
      v: { excess: round(value), day: round(excess(i, 1) ?? NaN) } }
  }
  const turnover = test => i => {
    const found = i < 1 ? null : ratio(i)
    return found && { ...test(found.value, ret(i, 1)), v: { ratio: round(found.value), day: round(ret(i, 1)), ...(!found.actual && { estimated: true }) } }
  }
  const flow = i => context.flows?.get(bars[i].date)
  const streak = (i, who) => {
    let days = 0
    while (i - days >= 0 && flow(i - days)?.[who] > 0) days++
    return days
  }
  return {
    pullback: i => { const x = trend(i); if (!x) return null; const gap = Math.abs(x.gap)
      return { on: x.up && gap <= t.pullbackPercent, near: x.up && gap > t.pullbackPercent && gap <= t.pullbackNearPercent, v: { gap: round(x.gap) } } },
    'downtrend-rebound': i => { const x = trend(i); if (!x) return null
      return { on: x.down && [...Array(t.reboundWindow).keys()].some(back => reversal(i - back)), v: { gap: round(x.gap) } } },
    uptrend: i => { const x = trend(i), month = ret(i, t.trendReturnDays); if (!x || month === null) return null
      return { on: x.up && month >= t.trendReturnPercent, near: x.up && month >= t.trendNearPercent && month < t.trendReturnPercent, v: { month: round(month) } } },
    breakout: i => { const level = high(i); if (level === null) return null; const distance = change(level, closes[i])
      return { on: distance > 0, near: distance <= 0 && distance >= -t.boxNearPercent, level, holds: (j, at) => closes[j] > at, v: { distance: round(distance) } } },
    breakdown: i => { const level = low(i); if (level === null) return null; const distance = change(level, closes[i])
      return { on: distance < 0, near: distance >= 0 && distance <= t.boxNearPercent, level, holds: (j, at) => closes[j] < at, v: { distance: round(distance) } } },
    squeeze: i => { if (i < t.bollinger - 1 + t.squeezeLookback - 1) return null
      // Ties count against the signal, so a range that has not narrowed at all is never a squeeze.
      const widths = bands.slice(i - t.squeezeLookback + 1, i + 1).map(band => Math.round(band.width * 1e9))
      const rank = widths.filter(width => width <= widths.at(-1)).length
      return { on: rank <= Math.round(t.squeezeLookback * t.squeezePercentile), v: { width: round(bands[i].width * 100) } } },
    'upper-break': i => { if (i < t.bollinger) return null; const distance = change(bands[i].upper, closes[i])
      return { on: closes[i] > bands[i].upper && closes[i - 1] <= bands[i - 1].upper, near: distance <= 0 && distance >= -t.upperNearPercent,
        level: true, holds: j => closes[j] > bands[j].upper, v: { distance: round(distance) } } },
    'fall-rebound': i => { if (i < t.fallDays + 1) return null
      let fell = true
      for (let j = i - t.fallDays; j < i; j++) fell &&= closes[j] < closes[j - 1]
      return { on: fell && up(i), v: { day: round(ret(i, 1)) } } },
    'low-rebound': i => { if (i < t.lowWindow - 1) return null
      const distance = change(Math.min(...bars.slice(i - t.lowWindow + 1, i + 1).map(bar => bar.low)), closes[i])
      return { on: up(i) && distance >= 0 && distance <= t.lowDistancePercent, v: { distance: round(distance) } } },
    'rsi-recovery': i => { if (i < t.rsiMinBars - 1) return null
      return { on: strength[i - 1] <= t.rsiOversold && strength[i] > t.rsiOversold, near: strength[i] <= t.rsiOversold, v: { rsi: round(strength[i]) } } },
    'volume-up': turnover((value, day) => ({ on: value >= t.turnoverUp && day > 0 })),
    'sideways-volume': turnover((value, day) => ({ on: value >= t.turnoverUp && Math.abs(day) <= t.sidewaysPercent })),
    surge: turnover(value => ({ on: value >= t.surge, near: value >= t.surgeNear && value < t.surge })),
    'strong-vs-index': relative(1),
    'weak-vs-index': relative(-1),
    'flow-joint': i => { const row = flow(i); return row && row.foreign !== null && row.institution !== null
      ? { on: row.foreign > 0 && row.institution > 0, v: { foreign: row.foreign, institution: row.institution } } : null },
    'flow-streak': i => { if (!flow(i)) return null; const foreign = streak(i, 'foreign'), institution = streak(i, 'institution')
      return { on: Math.max(foreign, institution) >= t.flowStreak, v: { foreignDays: foreign, institutionDays: institution } } },
  }
}

const events = new Set(['fall-rebound', 'volume-up', 'sideways-volume', 'surge', 'rsi-recovery'])
/**
 * The trading day a row's day figure (`v.day`) belongs to, as MM-DD. An event keeps the figure of the day it was
 * confirmed; every other figure is read on the latest bar, which an exited row does not carry.
 */
export const dayFigureDate = row => !events.has(row.sig) && row.st === 'exited' ? '최근 거래일' : row.last.slice(5)
const levels = new Set(['breakout', 'breakdown', 'upper-break'])
const clean = v => Object.fromEntries(Object.entries(v).filter(([, value]) => typeof value !== 'number' || Number.isFinite(value)))

// `first` = the day the condition was first met in its current run, `last` = the latest day it held,
// `age` = confirmed bars since `last` (0 = the latest bar).
function judge(id, test, bars) {
  const last = bars.length - 1
  const now = test(last)
  if (!now) return { undetermined: true }
  const hit = (state, first, at, v = now.v) => ({ id, state, first: bars[first].date, last: bars[at].date, age: last - at, v: clean(v) })
  if (levels.has(id)) {
    // The latest confirmation within the holding window whose line has not been given back since.
    for (let at = last; at >= Math.max(0, last - t.boxHoldSessions); at--) {
      const then = test(at)
      if (!then?.on || id !== 'upper-break' && test(at - 1)?.on) continue
      // Measured against the line that was broken, not the box as it has moved since.
      const against = id === 'upper-break' ? now.v : { distance: round(change(then.level, bars[last].close)) }
      let broken = -1
      for (let j = at + 1; j <= last && broken < 0; j++) if (!now.holds(j, then.level)) broken = j
      if (broken < 0) return { hit: hit(at === last ? 'confirmed' : 'held', at, last, against) }
      if (broken === last) return { hit: hit('exited', at, last - 1, against) }
      break
    }
    // Still beyond today's line after an older run: a state that keeps holding.
    if (now.on && id !== 'upper-break') {
      let first = last
      while (first > 0 && test(first - 1)?.on) first--
      return { hit: hit('held', first, last) }
    }
    return now.near ? { hit: hit('approach', last, last) } : {}
  }
  if (events.has(id)) {
    for (let back = 0; back <= t.recentSessions; back++) {
      const then = test(last - back)
      if (then?.on) return { hit: hit('confirmed', last - back, last - back, then.v) }
    }
    return now.near ? { hit: hit('approach', last, last) } : {}
  }
  if (now.on) {
    let first = last
    while (first > 0 && test(first - 1)?.on) first--
    return { hit: hit(first === last ? 'confirmed' : 'held', first, last) }
  }
  if (test(last - 1)?.on) {
    let first = last - 1
    while (first > 0 && test(first - 1)?.on) first--
    return { hit: hit('exited', first, last - 1) }
  }
  return now.near ? { hit: hit('approach', last, last) } : {}
}

/**
 * Judges every signal on the latest bar. `context.index` maps a date to the benchmark close, `context.flows` a date to
 * { foreign, institution } net buying of this stock; without them those signals are undetermined, never guessed.
 */
export function evaluate(bars, context = {}) {
  const hits = [], undetermined = []
  if (bars.length < 2) return { hits, undetermined: signals.map(signal => signal.id) }
  const tests = builders(bars, context)
  for (const { id } of signals) {
    const test = i => i >= 0 ? tests[id](i) : null
    const result = judge(id, test, bars)
    if (result.undetermined) undetermined.push(id)
    else if (result.hit) hits.push(result.hit)
  }
  return { hits, undetermined }
}

// ---- Result views (shared by the API and the sample preview) ----
export const screenerMarkets = Object.freeze(['KR', 'US'])
export const isRisk = hit => hit.st === 'exited' || !!signalById(hit.sig)?.risk
const rank = { confirmed: 0, held: 1, approach: 2, exited: 3 }
const order = (a, b) => rank[a.st] - rank[b.st] || a.age - b.age || b.money - a.money || a.s.localeCompare(b.s)

/** Rows of one symbol: one per signal it meets. `info` = { m, x, s, n }. */
export function screenSymbol(info, bars, context, tally) {
  const { hits, undetermined } = evaluate(bars, context)
  if (tally) for (const id of undetermined) tally[id] = (tally[id] ?? 0) + 1
  const money = bars.length ? bars.at(-1).turnover ?? bars.at(-1).close * bars.at(-1).volume : 0
  return hits.map(({ id, state, ...hit }) => ({ ...info, sig: id, st: state, ...hit, money }))
}

// Signals on the KOSPI comparison use the owner-only index feed, so other members do not receive them.
const ownerOnly = hit => hit.m === 'KR' && (hit.sig === 'strong-vs-index' || hit.sig === 'weak-vs-index')
function visible(snapshot, owner) {
  const rows = owner ? snapshot.hits : snapshot.hits.filter(hit => !ownerOnly(hit))
  const bySymbol = new Map()
  for (const row of [...rows].sort(order)) {
    const key = row.m + ':' + row.s
    if (!bySymbol.has(key)) bySymbol.set(key, [])
    bySymbol.get(key).push(row.sig)
  }
  return { rows, decorate: row => ({ ...row, all: bySymbol.get(row.m + ':' + row.s) }) }
}
function meta(snapshot, owner) {
  const markets = structuredClone(snapshot.markets)
  if (!owner && markets.KR) {
    markets.KR.index = null
    if (markets.KR.undetermined) for (const id of ['strong-vs-index', 'weak-vs-index']) markets.KR.undetermined[id] = markets.KR.analyzed
  }
  return { computedAt: snapshot.computedAt, computeMs: snapshot.computeMs, markets }
}

/**
 * What a hit means for "today": `fresh` was confirmed on the latest confirmed bar, `held` was confirmed earlier and still
 * holds on it, `past` is an earlier one-day confirmation or a signal that has been left. One rule for the counts and the screens.
 */
export const signalAge = row => row.st === 'approach' ? 'approach' : row.st === 'held' ? 'held'
  : row.st === 'confirmed' && row.age === 0 ? 'fresh' : 'past'
const stocks = (rows, keep) => new Set(rows.filter(keep).map(row => row.s)).size

/** Counts, the first rows of every signal, and the rows of the asked watchlist symbols (`KR:005930`). */
export function overviewView(snapshot, { owner = false, watch = [], top = 10 } = {}) {
  const { rows, decorate } = visible(snapshot, owner)
  const counts = {}, lists = {}, summary = {}
  for (const signal of signals) {
    counts[signal.id] = {}; lists[signal.id] = {}
    for (const m of screenerMarkets) {
      const own = rows.filter(row => row.sig === signal.id && row.m === m).sort(order)
      counts[signal.id][m] = Object.fromEntries(Object.keys(rank).map(state => [state, own.filter(row => row.st === state).length]))
      lists[signal.id][m] = own.slice(0, top).map(decorate)
    }
  }
  for (const m of screenerMarkets) {
    const own = rows.filter(row => row.m === m)
    summary[m] = { symbols: new Set(own.map(row => row.s)).size, hits: own.length,
      fresh: snapshot.markets[m]?.status === 'stale' ? 0 : own.filter(row => row.st === 'confirmed' && row.age === 0 && !isRisk(row)).length,
      approach: own.filter(row => row.st === 'approach' && !isRisk(row)).length,
      held: own.filter(row => row.st === 'held' && !isRisk(row)).length,
      risk: own.filter(isRisk).length,
      // Stocks, not hits: one stock with several signals counts once in its group (it can be in more than one group).
      unique: { up: stocks(own, row => !isRisk(row) && (row.st === 'confirmed' || row.st === 'held')),
        down: stocks(own, isRisk), watch: stocks(own, row => !isRisk(row) && row.st === 'approach'),
        // The same non-risk stocks split by when they were confirmed. A stale result has nothing confirmed today.
        fresh: snapshot.markets[m]?.status === 'stale' ? 0 : stocks(own, row => !isRisk(row) && signalAge(row) === 'fresh'),
        held: stocks(own, row => !isRisk(row) && signalAge(row) === 'held'),
        // Current risks only: a risk that was left or confirmed on an earlier day is not one of today's.
        risk: stocks(own, row => isRisk(row) && signalAge(row) !== 'past') } }
  }
  const wanted = new Set(watch)
  return { ...meta(snapshot, owner), summary, counts, top: lists,
    watch: rows.filter(row => wanted.has(row.m + ':' + row.s)).sort(order).map(decorate) }
}

/** Every row of one signal or one state, capped per market so a broad signal stays readable. */
export function listView(snapshot, { owner = false, signal, state, limit = 300 } = {}) {
  const { rows, decorate } = visible(snapshot, owner)
  const matched = rows.filter(row => (!signal || row.sig === signal) && (!state || row.st === state)).sort(order)
  const items = screenerMarkets.flatMap(m => matched.filter(row => row.m === m).slice(0, limit))
  return { computedAt: snapshot.computedAt, total: Object.fromEntries(screenerMarkets.map(m => [m, matched.filter(row => row.m === m).length])), items: items.map(decorate) }
}
