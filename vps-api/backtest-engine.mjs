// Strategy backtest: a pure function over confirmed daily bars. No I/O, no clock, no random numbers, so one input always gives
// one result. The strategy conditions are the auto-discovery ones (`strategyTimeline`), never a copy.
//
// Execution rules, fixed here and stated on the screen:
//  - A signal is judged on the confirmed close of day i and filled at the OPEN of day i + 1. Nothing is filled at the signal close.
//  - Exits (signal released, stop loss, take profit, holding days) are judged on the close as well and filled at the next open,
//    so a gap through a stop fills at the open, not at the stop price.
//  - One position at a time, whole shares, all available cash. Slippage moves each fill against the trader; the fee applies to
//    both sides and the sell tax to sales. Cash earns nothing.
//  - A signal on the last bar is reported as pending, not as a trade. An open position is valued at the last close, without exit costs.
import { discoveryConfig, strategies, strategyTimeline } from './discovery-signals-provider.mjs'

export const backtestConfig = Object.freeze({
  version: 1,
  periods: Object.freeze({ '3M': 63, '6M': 126, '1Y': 252 }),
  // The first day a strategy can be judged is minBars - 2 (the discovery rule); fewer sessions than this are not a result.
  minSessions: 20,
  yearSessions: 252,
  // A daily move beyond the ±30% limit means the unadjusted prices before it are on another basis (split, capital change).
  basisJump: 0.305,
  limits: Object.freeze({ capital: Object.freeze({ KR: [100_000, 1e12], US: [100, 1e9] }), percent: [0, 5], stop: [0.5, 50], take: [0.5, 500], hold: [1, 252] }),
})

/** Costs a new run starts with. They are editable starting points, not quotes of any broker's schedule. */
export const defaultCosts = Object.freeze({
  KR: Object.freeze({ feePercent: 0.015, taxPercent: 0.18, slippagePercent: 0.1 }),
  US: Object.freeze({ feePercent: 0.1, taxPercent: 0, slippagePercent: 0.1 }),
})
export const defaultCapital = Object.freeze({ KR: 10_000_000, US: 10_000 })

const strategyIds = new Set(strategies.map(strategy => strategy.id))
const isNumber = value => typeof value === 'number' && Number.isFinite(value)
const within = (value, [low, high]) => isNumber(value) && value >= low && value <= high
const optional = (value, range) => value === null || value === undefined ? null : within(value, range) ? value : undefined

/** Validated parameters with every default filled in, or the name of the first invalid field. */
export function normalizeParams(input) {
  const { limits } = backtestConfig
  const market = input?.market
  if (market !== 'KR' && market !== 'US') return { ok: false, field: 'market' }
  if (!strategyIds.has(input.strategy)) return { ok: false, field: 'strategy' }
  if (!(input.period in backtestConfig.periods)) return { ok: false, field: 'period' }
  const costs = defaultCosts[market]
  const params = {
    market, strategy: input.strategy, period: input.period,
    capital: input.capital ?? defaultCapital[market],
    feePercent: input.feePercent ?? costs.feePercent, taxPercent: input.taxPercent ?? costs.taxPercent,
    slippagePercent: input.slippagePercent ?? costs.slippagePercent,
    entryMode: input.entryMode ?? 'new', exitOnRelease: input.exitOnRelease ?? true,
    stopLossPercent: optional(input.stopLossPercent, limits.stop), takeProfitPercent: optional(input.takeProfitPercent, limits.take),
    maxHoldDays: optional(input.maxHoldDays, limits.hold),
  }
  if (!within(params.capital, limits.capital[market])) return { ok: false, field: 'capital' }
  for (const field of ['feePercent', 'taxPercent', 'slippagePercent']) if (!within(params[field], limits.percent)) return { ok: false, field }
  for (const field of ['stopLossPercent', 'takeProfitPercent', 'maxHoldDays']) if (params[field] === undefined) return { ok: false, field }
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
function sharpe(equity) {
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

/**
 * Runs one strategy over one stock. `bars` are confirmed daily bars, oldest first; `unadjusted` marks prices that are not
 * adjusted for splits (Korean closes), whose series is cut at a price-basis break.
 */
export function runBacktest(bars, input, { unadjusted = input?.market === 'KR' } = {}) {
  const checked = normalizeParams(input)
  if (!checked.ok) return { status: 'unavailable', reason: 'invalid-params', field: checked.field }
  const { params } = checked
  const usable = usableBars(bars, unadjusted)
  if (!usable) return { status: 'unavailable', reason: 'invalid-bars' }
  const series = usable.bars, n = series.length
  const first = Math.max(n - backtestConfig.periods[params.period], discoveryConfig.minBars - 2, 1)
  if (n - first < backtestConfig.minSessions) {
    return { status: 'unavailable', reason: usable.basisBreak ? 'price-basis-break' : 'insufficient-history', sessions: n, basisBreak: usable.basisBreak }
  }
  const timeline = strategyTimeline(series)
  const met = i => timeline[i]?.includes(params.strategy) ?? false
  const { feePercent, taxPercent, slippagePercent } = params
  const fee = feePercent / 100, tax = taxPercent / 100, slip = slippagePercent / 100

  let cash = params.capital, shares = 0, position = null, order = null
  const trades = [], skipped = [], curve = [{ date: series[first - 1].date, equity: params.capital }]
  for (let i = first; i < n; i++) {
    const bar = series[i]
    if (order) {
      if (order.side === 'buy') {
        const price = bar.open * (1 + slip)
        const count = Math.floor(cash / (price * (1 + fee)))
        if (count >= 1) {
          const cost = count * price * (1 + fee)
          cash -= cost; shares = count
          position = { index: i, date: bar.date, price, shares: count, cost, reason: order.reason }
        } else skipped.push({ date: bar.date, reason: 'cash' })
      } else {
        const price = bar.open * (1 - slip)
        const proceeds = shares * price * (1 - fee - tax)
        cash += proceeds
        trades.push({ entryDate: position.date, entryPrice: position.price, shares, exitDate: bar.date, exitPrice: price,
          entryReason: position.reason, exitReason: order.reason, pnl: proceeds - position.cost, percent: (proceeds / position.cost - 1) * 100,
          days: i - position.index, open: false })
        shares = 0; position = null
      }
      order = null
    }
    curve.push({ date: bar.date, equity: cash + shares * bar.close })
    if (!position) {
      if (met(i) && (params.entryMode === 'met' || (timeline[i - 1] !== null && !met(i - 1)))) order = { side: 'buy', reason: 'signal' }
    } else {
      const held = i - position.index
      const move = bar.close / position.price - 1
      const reason = params.stopLossPercent !== null && move <= -params.stopLossPercent / 100 ? 'stop'
        : params.takeProfitPercent !== null && move >= params.takeProfitPercent / 100 ? 'take'
          : params.exitOnRelease && !met(i) ? 'release'
            : params.maxHoldDays !== null && held >= params.maxHoldDays ? 'hold-days' : null
      if (reason) order = { side: 'sell', reason }
    }
  }
  const last = series[n - 1]
  const pending = order ? { side: order.side, reason: order.reason, signalDate: last.date } : null
  if (position) {
    const value = shares * last.close
    trades.push({ entryDate: position.date, entryPrice: position.price, shares, exitDate: last.date, exitPrice: last.close, entryReason: position.reason,
      exitReason: null, pnl: value - position.cost, percent: (value / position.cost - 1) * 100, days: n - 1 - position.index, open: true })
  }
  const closed = trades.filter(trade => !trade.open)
  const wins = closed.filter(trade => trade.pnl > 0), losses = closed.filter(trade => trade.pnl < 0)
  const equity = curve.map(point => point.equity), final = equity.at(-1)
  const avgWin = wins.length ? mean(wins.map(trade => trade.pnl)) : null
  const avgLoss = losses.length ? mean(losses.map(trade => trade.pnl)) : null
  const requested = backtestConfig.periods[params.period]
  return {
    status: 'ok',
    version: { backtest: backtestConfig.version, discovery: discoveryConfig.version },
    params,
    data: { lastDate: last.date, firstDate: series[0].date, sessions: n, basisBreak: usable.basisBreak, adjustment: unadjusted ? 'unadjusted' : 'adjusted' },
    window: { from: series[first].date, to: last.date, baseline: series[first - 1].date, sessions: n - first, requestedSessions: requested, shortened: n - first < requested },
    metrics: {
      finalEquity: final, returnPercent: (final / params.capital - 1) * 100, maxDrawdownPercent: maxDrawdown(equity),
      cagrPercent: annualized(params.capital, final, curve[0].date, last.date), sharpe: sharpe(equity),
      trades: closed.length, openTrades: trades.length - closed.length, wins: wins.length, losses: losses.length,
      winRatePercent: closed.length ? wins.length / closed.length * 100 : null,
      realizedPnl: closed.reduce((sum, trade) => sum + trade.pnl, 0), avgWin, avgLoss,
      payoff: avgWin !== null && avgLoss !== null ? avgWin / Math.abs(avgLoss) : null,
    },
    curve, monthly: monthlyReturns(curve), trades, skipped, pending,
    // Buy and hold of the same stock over the same window, from the same baseline close, without costs.
    hold: series.slice(first - 1).map(bar => ({ date: bar.date, equity: params.capital * bar.close / series[first - 1].close })),
  }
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
