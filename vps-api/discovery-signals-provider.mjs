// Auto-discovery strategies: pure functions over confirmed daily bars, shared by the API (calculation) and the screens
// (names and conditions), so what is explained cannot drift from what is calculated. No I/O, no clock, no live quote.
// A bar is { date, open, high, low, close, volume, turnover? }, oldest first. Every test at index i reads bars 0..i only.
import { ema, rsi } from './signals-provider.mjs'

// Every threshold, window and minimum history of the feature. These are initial values chosen for v3.22, not values
// validated against returns: raise `version` when one changes, and stored results are calculated again.
export const discoveryConfig = Object.freeze({
  version: 1,
  // One more bar than the evaluation needs, so the previous day can be judged too (신규 / 유지 / 해제).
  minBars: 121,
  ema: { short: 20, mid: 50, long: 100 },
  macd: { fast: 12, slow: 26, signal: 9 },
  rsiPeriod: 14,
  volumeWindow: 20,
  uptrend: { slopeDays: 10 },
  reversal: { within: 5 },
  pullback: { slopeDays: 10, supportPercent: 3, highWindow: 20, offHighPercent: 3 },
  volume: { ratio: 2, dayPercent: 2 },
  breakout: { window: 60, nearPercent: 2, ratio: 1.2 },
  oversold: { floor: 30, within: 10, recover: 40, bounceDays: 3 },
  composite: { min: 2 },
  risk: {
    // Average daily traded value over the volume window.
    liquidity: { KR: 500_000_000, US: 5_000_000 },
    surge: { days: 5, percent: 20 },
    overheat: { rsi: 75 },
    volatility: { days: 20, percent: 8 },
  },
})
const c = discoveryConfig

export const strategies = Object.freeze([
  { id: 'uptrend', name: '상승 추세', rules: [
    `종가 > EMA${c.ema.short} > EMA${c.ema.mid} > EMA${c.ema.long}`, `EMA${c.ema.mid}이 ${c.uptrend.slopeDays}거래일 전보다 높음`] },
  { id: 'reversal', name: '추세 전환', rules: [
    `종가 > EMA${c.ema.mid}, 최근 ${c.reversal.within}거래일 안에는 EMA${c.ema.mid} 이하였음`,
    `MACD(${c.macd.fast}, ${c.macd.slow}, ${c.macd.signal}) 히스토그램 양수, 최근 ${c.reversal.within}거래일 안에는 0 이하였음`] },
  { id: 'pullback', name: '눌림목', rules: [
    `EMA${c.ema.mid} > EMA${c.ema.long}, EMA${c.ema.mid}이 ${c.pullback.slopeDays}거래일 전보다 높음`,
    `종가가 EMA${c.ema.mid} 이상이고 EMA${c.ema.short} 또는 EMA${c.ema.mid}에서 ±${c.pullback.supportPercent}% 안`,
    `종가가 최근 ${c.pullback.highWindow}일 고가보다 ${c.pullback.offHighPercent}% 이상 낮음`] },
  { id: 'volume', name: '거래량 증가', rules: [
    `거래량이 직전 ${c.volumeWindow}거래일 평균의 ${c.volume.ratio}배 이상`, `종가가 전일보다 ${c.volume.dayPercent}% 이상 높음`] },
  { id: 'breakout', name: '돌파 후보', rules: [
    `종가가 직전 ${c.breakout.window}거래일 고가의 −${c.breakout.nearPercent}% 이내이거나 그 위`,
    `종가 > EMA${c.ema.mid}`, `거래량이 직전 ${c.volumeWindow}거래일 평균의 ${c.breakout.ratio}배 이상`] },
  { id: 'oversold', name: '과매도 회복', rules: [
    `최근 ${c.oversold.within}거래일 안에 RSI(${c.rsiPeriod}) ${c.oversold.floor} 이하`, `현재 RSI ${c.oversold.recover} 이상`,
    `종가가 전일과 ${c.oversold.bounceDays}거래일 전보다 높음`] },
  { id: 'composite', name: '복합 신호', rules: [`위 전략 중 ${c.composite.min}개 이상을 같은 날 충족`] },
])
export const strategyById = id => strategies.find(strategy => strategy.id === id)
export const stateLabels = Object.freeze({ new: '신규', kept: '유지', released: '해제' })
export const riskLabels = Object.freeze({
  liquidity: { name: '유동성 낮음', rule: `최근 ${c.volumeWindow}거래일 평균 거래대금 5억 원(미국 500만 달러) 미만` },
  surge: { name: '단기 급등', rule: `${c.risk.surge.days}거래일 수익률 ${c.risk.surge.percent}% 이상` },
  overheat: { name: '과열', rule: `RSI(${c.rsiPeriod}) ${c.risk.overheat.rsi} 이상` },
  volatility: { name: '변동폭 큼', rule: `최근 ${c.risk.volatility.days}거래일 평균 (고가 − 저가) ÷ 종가 ${c.risk.volatility.percent}% 이상` },
})

// ETF·ETN are not analysed with stock rules. KRX share files hold none; the US cache mixes them and records no
// instrument type, so the known funds are excluded by ticker (sector and index funds this app collects, plus the common ones).
export const usFunds = new Set(`SPY VOO IVV VTI QQQ QQQM DIA IWM SCHD SCHG SCHX VYM VIG VUG VTV VGT VXUS VEA VWO VT EFA EEM
  XLB XLC XLE XLF XLI XLK XLP XLRE XLU XLV XLY SMH SOXX SOXL SOXS TQQQ SQQQ UPRO SPXL SPXS TNA TZA UVXY VXX
  GLD IAU SLV USO UNG TLT IEF SHY BND AGG LQD HYG TIP SGOV BIL JEPI JEPQ DGRO SPLG SPYG SPYV SPYD RSP
  ARKK ARKG ARKW IBIT FBTC BITO ETHA KWEB FXI EWY EWJ INDA VNQ IBB XBI IYR ITA ITB XHB XOP KRE XRT OIH GDX GDXJ
  TSLL NVDL CONL MSTU MSTX TSLY NVDY QYLD XYLD RYLD COWZ MOAT QUAL MTUM USMV SPMO`.split(/\s+/))

const round = value => Math.round(value * 100) / 100
const change = (from, to) => (to / from - 1) * 100

/** MACD histogram; null until both the slow average and the signal line exist. */
export function macdHistogram(closes, { fast, slow, signal } = c.macd) {
  const quick = ema(closes, fast), base = ema(closes, slow)
  const out = new Array(closes.length).fill(null)
  if (closes.length < slow) return out
  const line = closes.slice(slow - 1).map((_, k) => quick[k + slow - 1] - base[k + slow - 1])
  const smooth = ema(line, signal)
  for (let k = 0; k < line.length; k++) if (smooth[k] !== null) out[k + slow - 1] = line[k] - smooth[k]
  return out
}

/** Indicators of one stock, each calculated once and shared by every strategy and every judged day. */
function indicators(bars) {
  const closes = bars.map(bar => bar.close)
  return { bars, closes, short: ema(closes, c.ema.short), mid: ema(closes, c.ema.mid), long: ema(closes, c.ema.long),
    strength: rsi(closes, c.rsiPeriod), histogram: macdHistogram(closes) }
}

function volumeRatio(bars, i) {
  let sum = 0
  for (let j = i - c.volumeWindow; j < i; j++) sum += bars[j].volume
  return sum > 0 ? bars[i].volume / (sum / c.volumeWindow) : null
}
function priorHigh(bars, from, to) {
  let high = -Infinity
  for (let j = from; j < to; j++) high = Math.max(high, bars[j].high)
  return high
}

const tests = {
  uptrend: ({ closes, short, mid, long }, i) =>
    closes[i] > short[i] && short[i] > mid[i] && mid[i] > long[i] && mid[i] > mid[i - c.uptrend.slopeDays],
  reversal: ({ closes, mid, histogram }, i) => {
    if (!(closes[i] > mid[i] && histogram[i] > 0)) return false
    let below = false, flat = false
    for (let j = i - c.reversal.within; j < i; j++) {
      below ||= closes[j] <= mid[j]
      flat ||= histogram[j] !== null && histogram[j] <= 0
    }
    return below && flat
  },
  pullback: ({ bars, closes, short, mid, long }, i) => {
    const p = c.pullback
    if (!(mid[i] > long[i] && mid[i] > mid[i - p.slopeDays] && closes[i] >= mid[i])) return false
    const near = Math.min(Math.abs(change(short[i], closes[i])), Math.abs(change(mid[i], closes[i])))
    return near <= p.supportPercent && change(priorHigh(bars, i - p.highWindow + 1, i + 1), closes[i]) <= -p.offHighPercent
  },
  volume: ({ bars, closes }, i) => volumeRatio(bars, i) >= c.volume.ratio && change(closes[i - 1], closes[i]) >= c.volume.dayPercent,
  breakout: ({ bars, closes, mid }, i) => closes[i] > mid[i] && volumeRatio(bars, i) >= c.breakout.ratio &&
    change(priorHigh(bars, i - c.breakout.window, i), closes[i]) >= -c.breakout.nearPercent,
  oversold: ({ closes, strength }, i) => {
    const o = c.oversold
    if (!(strength[i] >= o.recover && closes[i] > closes[i - 1] && closes[i] > closes[i - o.bounceDays])) return false
    for (let j = i - o.within; j < i; j++) if (strength[j] <= o.floor) return true
    return false
  },
}
const baseIds = Object.keys(tests)

function metAt(data, i) {
  const met = baseIds.filter(id => tests[id](data, i))
  if (met.length >= c.composite.min) met.push('composite')
  return met
}

/**
 * Strategy ids met on every bar, judged with the same tests the screen runs on its latest bar (backtests read this, so the
 * conditions are not copied). null before the history is long enough to judge; bar i is judged from bars 0..i only.
 */
export function strategyTimeline(bars) {
  const data = indicators(bars)
  return bars.map((_, i) => i < c.minBars - 2 ? null : metAt(data, i))
}

const validBar = bar => [bar.open, bar.high, bar.low, bar.close].every(value => Number.isFinite(value) && value > 0)
  && bar.high >= bar.low && Number.isFinite(bar.volume) && bar.volume >= 0

/** Why a series cannot be judged on `date`, or null when it can. */
export function exclusionOf(bars, date) {
  if (!bars.length || !bars.at(-1).date) return 'undated'
  if (bars.at(-1).date !== date) return 'delayed'
  if (!bars.every(validBar)) return 'anomaly'
  if (bars.at(-1).volume === 0) return 'suspended'
  if (bars.length < c.minBars) return 'insufficient'
  return null
}

function risksOf(data, market) {
  const { bars, closes, strength } = data, i = bars.length - 1, r = c.risk, out = []
  const window = bars.slice(-c.volumeWindow)
  const money = window.reduce((sum, bar) => sum + (bar.turnover ?? bar.close * bar.volume), 0) / window.length
  if (money < r.liquidity[market]) out.push({ id: 'liquidity', value: Math.round(money) })
  const run = change(closes[i - r.surge.days], closes[i])
  if (run >= r.surge.percent) out.push({ id: 'surge', value: round(run) })
  if (strength[i] >= r.overheat.rsi) out.push({ id: 'overheat', value: round(strength[i]) })
  const range = bars.slice(-r.volatility.days).reduce((sum, bar) => sum + (bar.high - bar.low) / bar.close, 0) / r.volatility.days * 100
  if (range >= r.volatility.percent) out.push({ id: 'volatility', value: round(range) })
  return out
}

/**
 * Judges one stock on its latest bar and on the one before it. Returns null when it is neither a candidate now nor was one
 * on the previous bar; otherwise one row, however many strategies it meets. Call only for series `exclusionOf` accepts.
 */
export function evaluateStock(bars, market) {
  const data = indicators(bars), last = bars.length - 1
  const now = metAt(data, last), before = metAt(data, last - 1)
  if (!now.length && !before.length) return null
  // First day of the unbroken run that contains `at`, as far back as the saved history can judge.
  const firstOf = (at, on) => {
    let first = at
    while (first - 1 >= c.minBars - 2 && on(metAt(data, first - 1))) first--
    return bars[first].date
  }
  const items = [
    ...now.map(id => ({ id, st: before.includes(id) ? 'kept' : 'new', first: firstOf(last, met => met.includes(id)) })),
    ...before.filter(id => !now.includes(id)).map(id => ({ id, st: 'released', first: firstOf(last - 1, met => met.includes(id)) })),
  ]
  const st = !now.length ? 'released' : before.length ? 'kept' : 'new'
  const bar = bars[last]
  const ratio = volumeRatio(bars, last)
  return {
    st, first: firstOf(now.length ? last : last - 1, met => met.length > 0), strategies: items,
    close: bar.close, change: round(change(bars[last - 1].close, bar.close)), money: Math.round(bar.turnover ?? bar.close * bar.volume),
    risks: risksOf(data, market),
    values: { ema20: round(data.short[last]), ema50: round(data.mid[last]), ema100: round(data.long[last]), rsi: round(data.strength[last]),
      macd: data.histogram[last] === null ? null : round(data.histogram[last]), volumeRatio: ratio === null ? null : round(ratio),
      high60: priorHigh(bars, last - c.breakout.window, last) },
  }
}
