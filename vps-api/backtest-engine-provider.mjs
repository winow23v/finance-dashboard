// Strategy backtest: a pure function over confirmed daily bars. No I/O, no clock, no random numbers, so one input always gives
// one result. The strategy conditions are the auto-discovery ones (`strategyTimeline`), never a copy.
//
// Execution rules, fixed here and stated on the screen:
//  - A signal is judged on the confirmed close of day i and filled at the OPEN of day i + 1. Nothing is filled at the signal close.
//  - Exits (signal released, stop loss, take profit, holding days) are judged on the close as well and filled at the next open,
//    so a gap through a stop fills at the open, not at the stop price.
//  - One position at a time, whole shares, all available cash. Slippage moves each fill against the trader (a buy up, a sale down,
//    never outside the day's range); fees apply per side, the sell tax by the sale date. Cash earns nothing.
//  - A day without volume is a halt: a buy order is dropped, a sell order waits for the next traded day.
//  - A signal on the last bar is reported as pending, not as a trade. An open position is valued at the last close, without exit costs.
//  - Buy and hold goes through the same executor (same fills, same costs), so a comparison is like for like.
// Costs, taxes and conversions that are not given are NOT estimated: the result says which were applied and which were not.
import { discoveryConfig, longBreakoutMinBars, longStrategy, longTimeline, strategies, strategyTimeline } from './discovery-signals-provider.mjs'
import { entryDecision, exitDecision } from './strategy-rules-provider.mjs'

export const backtestConfig = Object.freeze({
  version: 2,
  periods: Object.freeze({ '3M': 63, '6M': 126, '1Y': 252 }),
  // The first day a strategy can be judged is minBars - 2 (the discovery rule); fewer sessions than this are not a result.
  minSessions: 20,
  maxSessions: 504,
  yearSessions: 252,
  // A daily move beyond the ±30% limit means the unadjusted prices before it are on another basis (split, capital change).
  basisJump: 0.305,
  // A currency rate older than this many calendar days is not used for a day.
  rateStaleDays: 7,
  limits: Object.freeze({ capital: Object.freeze({ KR: [100_000, 1e12], US: [100, 1e9] }), percent: [0, 5], stop: [0.5, 50], take: [0.5, 500], hold: [1, 252] }),
})

export const defaultCapital = Object.freeze({ KR: 10_000_000, US: 10_000 })

/**
 * Korean sales tax by board and sale date, read from the official texts on 국가법령정보센터 (law.go.kr) on 2026-12-18:
 *  - 증권거래세: 증권거래세법 시행령 제5조 (탄력세율). 유가증권시장 0 (2025), 1만분의 5 (from 2026-01-01); 코스닥 1만분의 15 (2025), 1만분의 20
 *    (from 2026-01-01). Amendment 대통령령 제36001호 (2025-12-31), in force 2026-01-01; the earlier text is 제35359호 (2025-02-28).
 *  - 농어촌특별세: 농어촌특별세법 제5조 제1항 제5호 and 시행령 제5조 제1항: 1만분의 15 of the sale price on the 유가증권시장 only.
 * Dates before 2025-01-01, other boards (코넥스) and ETF·ETN products are not read from an official text here, so their tax is unknown (null).
 * The 양도 시기 of the statute is the settlement day; this table is applied to the fill day.
 */
export const koreanTaxSchedule = Object.freeze({
  source: '증권거래세법 시행령 제5조(제36001호·제35359호), 농어촌특별세법 제5조·시행령 제5조 — 국가법령정보센터 2026-12-18 열람',
  KOSPI: Object.freeze([{ from: '0000-01-01', percent: null }, { from: '2025-01-01', percent: 0.15 }, { from: '2026-01-01', percent: 0.20 }]),
  KOSDAQ: Object.freeze([{ from: '0000-01-01', percent: null }, { from: '2025-01-01', percent: 0.15 }, { from: '2026-01-01', percent: 0.20 }]),
})
/** The schedule for a Korean listing board, or null when no official schedule is known for it. */
export const taxScheduleFor = board => koreanTaxSchedule[board] ? koreanTaxSchedule[board].map(entry => ({ ...entry })) : null

const strategyIds = new Set([...strategies.map(strategy => strategy.id), longStrategy.id, 'hold'])
const isNumber = value => typeof value === 'number' && Number.isFinite(value)
const within = (value, [low, high]) => isNumber(value) && value >= low && value <= high
const optional = (value, range) => value === null || value === undefined ? null : within(value, range) ? value : undefined
const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)

/** Validated parameters with every default filled in, or the name of the first invalid field. */
export function normalizeParams(input) {
  const { limits } = backtestConfig
  const market = input?.market
  if (market !== 'KR' && market !== 'US') return { ok: false, field: 'market' }
  if (!strategyIds.has(input.strategy)) return { ok: false, field: 'strategy' }
  if (!(input.period in backtestConfig.periods)) return { ok: false, field: 'period' }
  const both = (specific, shared) => specific ?? shared ?? 0
  let taxSchedule = input.taxSchedule
  if (taxSchedule === undefined) taxSchedule = [{ from: '0000-01-01', percent: input.taxPercent ?? null }]
  const params = {
    market, strategy: input.strategy, period: input.period, sessions: input.sessions ?? null,
    capital: input.capital ?? defaultCapital[market],
    feeBuyPercent: both(input.feeBuyPercent, input.feePercent), feeSellPercent: both(input.feeSellPercent, input.feePercent),
    slipBuyPercent: both(input.slipBuyPercent, input.slippagePercent), slipSellPercent: both(input.slipSellPercent, input.slippagePercent),
    taxSchedule,
    entryMode: input.entryMode ?? 'new', exitOnRelease: input.exitOnRelease ?? true,
    stopLossPercent: optional(input.stopLossPercent, limits.stop), takeProfitPercent: optional(input.takeProfitPercent, limits.take),
    maxHoldDays: optional(input.maxHoldDays, limits.hold),
  }
  if (!within(params.capital, limits.capital[market])) return { ok: false, field: 'capital' }
  for (const field of ['feeBuyPercent', 'feeSellPercent', 'slipBuyPercent', 'slipSellPercent']) if (!within(params[field], limits.percent)) return { ok: false, field }
  for (const field of ['stopLossPercent', 'takeProfitPercent', 'maxHoldDays']) if (params[field] === undefined) return { ok: false, field }
  if (params.sessions !== null && !(Number.isInteger(params.sessions) && params.sessions >= backtestConfig.minSessions && params.sessions <= backtestConfig.maxSessions)) return { ok: false, field: 'sessions' }
  if (!Array.isArray(taxSchedule) || !taxSchedule.length || !taxSchedule.every((entry, i) => entry && isDate(entry.from) && (entry.percent === null || within(entry.percent, limits.percent))
    && (i === 0 || entry.from > taxSchedule[i - 1].from))) return { ok: false, field: 'taxSchedule' }
  if (params.entryMode !== 'new' && params.entryMode !== 'met') return { ok: false, field: 'entryMode' }
  if (typeof params.exitOnRelease !== 'boolean') return { ok: false, field: 'exitOnRelease' }
  return { ok: true, params }
}

const validBar = bar => bar && typeof bar.date === 'string' && [bar.open, bar.high, bar.low, bar.close].every(value => isNumber(value) && value > 0)
  && bar.high >= bar.low && isNumber(bar.volume) && bar.volume >= 0

/** The series after its last price-basis break (unadjusted prices only), or null when the dates or prices cannot be trusted. */
function usableBars(bars, unadjusted) {
  if (!Array.isArray(bars) || !bars.every(validBar)) return null
  for (let i = 1; i < bars.length; i++) if (bars[i].date <= bars[i - 1].date) return null
  let from = 0
  if (unadjusted) for (let i = 1; i < bars.length; i++) if (Math.abs(bars[i].close / bars[i - 1].close - 1) > backtestConfig.basisJump) from = i
  return { bars: from ? bars.slice(from) : bars, basisBreak: from ? bars[from].date : null }
}

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length
export function sharpeOf(equity) {
  const returns = []
  for (let i = 1; i < equity.length; i++) returns.push(equity[i] / equity[i - 1] - 1)
  if (returns.length < 2) return null
  const average = mean(returns)
  const deviation = Math.sqrt(returns.reduce((sum, value) => sum + (value - average) ** 2, 0) / (returns.length - 1))
  return deviation > 0 ? average / deviation * Math.sqrt(backtestConfig.yearSessions) : null
}
export function maxDrawdown(equity) {
  let peak = -Infinity, worst = 0
  for (const value of equity) {
    peak = Math.max(peak, value)
    worst = Math.min(worst, value / peak - 1)
  }
  return worst * 100
}
const dayCount = (from, to) => (Date.parse(to) - Date.parse(from)) / 864e5
/** Compound annual growth over calendar days. */
export function annualized(start, end, from, to) {
  const days = dayCount(from, to)
  return days > 0 && start > 0 && end > 0 ? ((end / start) ** (365 / days) - 1) * 100 : null
}

function monthlyReturns(curve) {
  const months = []
  let previous = curve[0].equity
  for (let i = 1; i < curve.length; i++) {
    const month = curve[i].date.slice(0, 7), last = i === curve.length - 1 || curve[i + 1].date.slice(0, 7) !== month
    if (!last) continue
    months.push({ month, percent: (curve[i].equity / previous - 1) * 100 })
    previous = curve[i].equity
  }
  return months
}

/** The sale-tax percent in force on a date, or null when the schedule has no known rate for it. */
function taxOn(schedule, date) {
  let found = null
  for (const entry of schedule) if (entry.from <= date) found = entry.percent
  return found
}

/** The first bar a strategy can be judged on. */
const warmupOf = strategy => strategy === longStrategy.id ? longBreakoutMinBars - 1 : discoveryConfig.minBars - 2

/** Series, window and shared strategy timeline of one stock: everything a run needs that does not depend on the strategy chosen. */
function prepare(bars, params, unadjusted) {
  const usable = usableBars(bars, unadjusted)
  if (!usable) return { failure: { status: 'unavailable', reason: 'invalid-bars' } }
  const series = usable.bars, n = series.length
  const requested = params.sessions ?? backtestConfig.periods[params.period]
  const first = Math.max(n - requested, warmupOf(params.strategy), 1)
  if (n - first < backtestConfig.minSessions) {
    return { failure: { status: 'unavailable', reason: usable.basisBreak ? 'price-basis-break' : 'insufficient-history', sessions: n, basisBreak: usable.basisBreak } }
  }
  return { series, n, first, requested, basisBreak: usable.basisBreak, unadjusted, timeline: strategyTimeline(series),
    long: params.strategy === longStrategy.id ? longTimeline(series) : null }
}

function simulate(context, params) {
  const { series, n, first } = context
  const timeline = params.strategy === longStrategy.id ? context.long : context.timeline
  const hold = params.strategy === 'hold'
  const met = hold ? () => true : i => timeline[i]?.includes(params.strategy) ?? false
  const entryMode = hold ? 'met' : params.entryMode
  const exitOnRelease = hold ? false : params.exitOnRelease
  const [stop, take, maxHold] = hold ? [null, null, null] : [params.stopLossPercent, params.takeProfitPercent, params.maxHoldDays]
  const feeBuy = params.feeBuyPercent / 100, feeSell = params.feeSellPercent / 100
  const slipBuy = params.slipBuyPercent / 100, slipSell = params.slipSellPercent / 100

  let cash = params.capital, shares = 0, position = null, order = null, unknownTaxSales = 0
  const trades = [], skipped = [], curve = [{ date: series[first - 1].date, equity: params.capital }]
  for (let i = first; i < n; i++) {
    const bar = series[i]
    // A halted day cannot fill anything: a buy is dropped, a sale waits for the next traded day.
    const halted = order !== null && bar.volume === 0
    if (halted && order.side === 'buy') { skipped.push({ date: bar.date, reason: 'halt' }); order = null }
    if (order && !halted) {
      if (order.side === 'buy') {
        const price = Math.min(bar.open * (1 + slipBuy), bar.high)
        const count = Math.floor(cash / (price * (1 + feeBuy)))
        if (count >= 1) {
          const cost = count * price * (1 + feeBuy)
          cash -= cost; shares = count
          position = { index: i, date: bar.date, price, shares: count, cost, reason: order.reason }
        } else skipped.push({ date: bar.date, reason: 'cash' })
      } else {
        const price = Math.max(bar.open * (1 - slipSell), bar.low)
        const rate = taxOn(params.taxSchedule, bar.date)
        if (rate === null) unknownTaxSales++
        const proceeds = shares * price * (1 - feeSell - (rate ?? 0) / 100)
        cash += proceeds
        trades.push({ entryDate: position.date, entryPrice: position.price, shares, exitDate: bar.date, exitPrice: price,
          entryReason: position.reason, exitReason: order.reason, pnl: proceeds - position.cost, percent: (proceeds / position.cost - 1) * 100,
          days: i - position.index, taxPercent: rate, open: false })
        shares = 0; position = null
      }
      order = null
    }
    curve.push({ date: bar.date, equity: cash + shares * bar.close })
    if (!position) {
      if (entryDecision({ metNow: met(i), metBefore: timeline[i - 1] === null ? null : met(i - 1), entryMode })) order = { side: 'buy', reason: 'signal' }
    } else {
      const reason = exitDecision({ move: bar.close / position.price - 1, held: i - position.index, metNow: met(i), exitOnRelease, stop, take, maxHold })
      if (reason) order = { side: 'sell', reason }
    }
  }
  const last = series[n - 1]
  const pending = order ? { side: order.side, reason: order.reason, signalDate: last.date } : null
  if (position) {
    const value = shares * last.close
    trades.push({ entryDate: position.date, entryPrice: position.price, shares, exitDate: last.date, exitPrice: last.close, entryReason: position.reason,
      exitReason: null, pnl: value - position.cost, percent: (value / position.cost - 1) * 100, days: n - 1 - position.index, taxPercent: null, open: true })
  }
  return { trades, skipped, curve, pending, unknownTaxSales }
}

function describe(context, params, run) {
  const { series, n, first } = context
  const { trades, curve } = run
  const closed = trades.filter(trade => !trade.open)
  const wins = closed.filter(trade => trade.pnl > 0), losses = closed.filter(trade => trade.pnl < 0)
  const equity = curve.map(point => point.equity), final = equity.at(-1)
  const avgWin = wins.length ? mean(wins.map(trade => trade.pnl)) : null
  const avgLoss = losses.length ? mean(losses.map(trade => trade.pnl)) : null
  return {
    metrics: {
      finalEquity: final, returnPercent: (final / params.capital - 1) * 100, maxDrawdownPercent: maxDrawdown(equity),
      cagrPercent: annualized(params.capital, final, curve[0].date, series[n - 1].date), sharpe: sharpeOf(equity),
      trades: closed.length, openTrades: trades.length - closed.length, wins: wins.length, losses: losses.length,
      winRatePercent: closed.length ? wins.length / closed.length * 100 : null,
      realizedPnl: closed.reduce((sum, trade) => sum + trade.pnl, 0), avgWin, avgLoss,
      payoff: avgWin !== null && avgLoss !== null ? avgWin / Math.abs(avgLoss) : null,
    },
    window: { from: series[first].date, to: series[n - 1].date, baseline: series[first - 1].date, sessions: n - first,
      requestedSessions: context.requested, shortened: n - first < context.requested },
  }
}

const costNotes = (params, run) => {
  const known = params.taxSchedule.some(entry => entry.percent !== null)
  return {
    feeBuyPercent: params.feeBuyPercent, feeSellPercent: params.feeSellPercent, slipBuyPercent: params.slipBuyPercent, slipSellPercent: params.slipSellPercent,
    // 'none': no tax rate was given or known; 'partial': some sales fell on dates without a known rate; 'applied': every sale had one.
    tax: !known ? 'none' : run.unknownTaxSales ? 'partial' : 'applied', unknownTaxSales: run.unknownTaxSales,
    taxSchedule: params.taxSchedule,
  }
}

function build(context, params, { withHold = true } = {}) {
  const run = simulate(context, params)
  const { metrics, window } = describe(context, params, run)
  const result = {
    status: 'ok',
    version: { backtest: backtestConfig.version, discovery: discoveryConfig.version },
    params,
    data: { lastDate: context.series[context.n - 1].date, firstDate: context.series[0].date, sessions: context.n, basisBreak: context.basisBreak,
      adjustment: context.unadjusted ? 'unadjusted' : 'adjusted' },
    window, metrics, costs: costNotes(params, run),
    curve: run.curve, monthly: monthlyReturns(run.curve), trades: run.trades, skipped: run.skipped, pending: run.pending,
  }
  if (withHold) {
    const hold = simulate(context, { ...params, strategy: 'hold' })
    const held = describe(context, { ...params, strategy: 'hold' }, hold)
    result.hold = hold.curve
    result.holdMetrics = held.metrics
  }
  return result
}

function setup(bars, input, options) {
  const checked = normalizeParams(input)
  if (!checked.ok) return { failure: { status: 'unavailable', reason: 'invalid-params', field: checked.field } }
  const context = prepare(bars, checked.params, options?.unadjusted ?? input.market === 'KR')
  return context.failure ? context : { context, params: checked.params }
}

/**
 * Runs one strategy over one stock. `bars` are confirmed daily bars, oldest first; `unadjusted` marks prices that are not
 * adjusted for splits (Korean closes), whose series is cut at a price-basis break.
 */
export function runBacktest(bars, input, options) {
  const prepared = setup(bars, input, options)
  return prepared.failure ?? build(prepared.context, prepared.params)
}

/** Every discovery strategy and buy and hold on the same stock, with the same window and costs, from one set of indicators. */
export function compareStrategies(bars, input, options) {
  const prepared = setup(bars, input, options)
  if (prepared.failure) return prepared.failure
  const { context, params } = prepared
  // The long breakout is compared only when it is the chosen strategy: its window starts much later than the others need.
  const rows = [...strategies.map(strategy => strategy.id), ...(context.long ? [longStrategy.id] : []), 'hold'].map(id => {
    const strategyParams = { ...params, strategy: id }
    const run = simulate(context, strategyParams)
    const { metrics } = describe(context, strategyParams, run)
    return { id, metrics, tax: costNotes(strategyParams, run).tax }
  })
  const base = describe(context, params, { trades: [], curve: [{ date: context.series[context.first - 1].date, equity: params.capital }] })
  return { status: 'ok', params, window: base.window, rows, version: { backtest: backtestConfig.version, discovery: discoveryConfig.version },
    data: { lastDate: context.series[context.n - 1].date, basisBreak: context.basisBreak } }
}

/**
 * Splits the requested window into an earlier analysis part and a later validation part, each an independent run that starts flat.
 * The validation run reads earlier bars only to warm up its indicators (past data, never later data); the analysis run never sees
 * a bar of the validation part. `validationPercent` is the share of the window held back.
 */
export function splitBacktest(bars, input, validationPercent, options) {
  const checked = normalizeParams(input)
  if (!checked.ok) return { status: 'unavailable', reason: 'invalid-params', field: checked.field }
  if (!(validationPercent >= 10 && validationPercent <= 50)) return { status: 'unavailable', reason: 'invalid-params', field: 'validationPercent' }
  const unadjusted = options?.unadjusted ?? input.market === 'KR'
  const usable = usableBars(bars, unadjusted)
  if (!usable) return { status: 'unavailable', reason: 'invalid-bars' }
  // The part of the requested window the history really covers: a short history shrinks both parts, so the share stays what it says.
  const requested = checked.params.sessions ?? backtestConfig.periods[checked.params.period]
  const total = Math.min(requested, usable.bars.length - Math.max(warmupOf(checked.params.strategy), 1))
  const validation = Math.round(total * validationPercent / 100), analysis = total - validation
  if (analysis < backtestConfig.minSessions || validation < backtestConfig.minSessions) return { status: 'unavailable', reason: 'insufficient-history', sessions: usable.bars.length }
  const analysisRun = runBacktest(usable.bars.slice(0, usable.bars.length - validation), { ...input, sessions: analysis }, { unadjusted: false })
  const validationRun = runBacktest(usable.bars, { ...input, sessions: validation }, { unadjusted: false })
  if (analysisRun.status !== 'ok') return analysisRun
  if (validationRun.status !== 'ok') return validationRun
  return { status: 'ok', analysis: analysisRun, validation: validationRun, validationPercent }
}

/** A benchmark index on the run's dates: each day takes the last index close on or before it, scaled to the starting capital. */
export function alignBenchmark(points, result) {
  if (result?.status !== 'ok' || !Array.isArray(points)) return null
  const sorted = points.filter(point => point && typeof point.at === 'string' && isNumber(point.value) && point.value > 0).sort((a, b) => a.at < b.at ? -1 : 1)
  const dates = result.curve.map(point => point.date)
  let cursor = -1
  const values = dates.map(date => {
    while (cursor + 1 < sorted.length && sorted[cursor + 1].at <= date) cursor++
    return cursor >= 0 ? sorted[cursor].value : null
  })
  // The index must cover the baseline day itself; a series that starts later is not a comparison over the same period.
  if (values.some(value => value === null) || sorted[0].at > dates[0] || sorted.at(-1).at < dates.at(-1)) return null
  const equity = values.map(value => result.params.capital * value / values[0])
  return { curve: dates.map((date, i) => ({ date, equity: equity[i] })), returnPercent: (equity.at(-1) / equity[0] - 1) * 100, maxDrawdownPercent: maxDrawdown(equity) }
}

/**
 * A dollar curve in won: each day uses the last USD/KRW rate on or before it (never a later one), at most `rateStaleDays` old.
 * Returns null when the rates do not cover every day of the curve.
 */
export function curveInWon(curve, rates) {
  if (!Array.isArray(curve) || !curve.length || !Array.isArray(rates)) return null
  const sorted = rates.filter(point => point && isDate(point.at) && isNumber(point.value) && point.value > 0).sort((a, b) => a.at < b.at ? -1 : 1)
  let cursor = -1
  const out = []
  for (const point of curve) {
    while (cursor + 1 < sorted.length && sorted[cursor + 1].at <= point.date) cursor++
    if (cursor < 0 || dayCount(sorted[cursor].at, point.date) > backtestConfig.rateStaleDays) return null
    out.push({ date: point.date, equity: point.equity * sorted[cursor].value, rate: sorted[cursor].value })
  }
  return out
}

/** Return, drawdown, annualised return and Sharpe of a won curve, with the starting and final rate used. */
export function wonSummary(won) {
  const equity = won.map(point => point.equity)
  return { startEquity: equity[0], finalEquity: equity.at(-1), returnPercent: (equity.at(-1) / equity[0] - 1) * 100, maxDrawdownPercent: maxDrawdown(equity),
    cagrPercent: annualized(equity[0], equity.at(-1), won[0].date, won.at(-1).date), sharpe: sharpeOf(equity), startRate: won[0].rate, finalRate: won.at(-1).rate }
}
