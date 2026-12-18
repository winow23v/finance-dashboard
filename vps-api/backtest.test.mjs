import assert from 'node:assert/strict'
import test from 'node:test'
import { strategyTimeline } from './discovery-signals-provider.mjs'
import { entryDecision, exitDecision } from './strategy-rules-provider.mjs'
import { alignBenchmark, annualized, backtestConfig, compareStrategies, curveInWon, koreanTaxSchedule, maxDrawdown, normalizeParams, runBacktest, sharpeOf, splitBacktest, taxScheduleFor, wonSummary } from './backtest-engine-provider.mjs'

const dateOf = i => new Date(Date.UTC(2025, 0, 1) + i * 864e5).toISOString().slice(0, 10)
// Open differs from close, so a fill at the signal close and a fill at the next open can never be confused.
const make = (closes, { open = (close, i) => close * (i % 2 ? 0.995 : 1.005), volume = () => 100_000 } = {}) =>
  closes.map((close, i) => { const o = open(close, i); return { date: dateOf(i), open: o, high: Math.max(o, close) * 1.01, low: Math.min(o, close) * 0.99, close, volume: volume(i) } })
// Flat, then a steady rise: the uptrend strategy turns on once, well inside a one-year window.
const rise = (flat = 150, up = 150) => [...Array(flat).fill(10_000), ...Array.from({ length: up }, (_, i) => 10_000 + (i + 1) * 40)]
const free = { feePercent: 0, taxPercent: 0, slippagePercent: 0 }
const run = (bars, extra = {}) => runBacktest(bars, { market: 'US', strategy: 'uptrend', period: '1Y', capital: 1_000_000, ...free, ...extra })
const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`)

test('the strategy timeline never reads a later bar: a shorter series gives the same answers for every day it covers', () => {
  // A noisy but deterministic series that switches several strategies on and off.
  let seed = 7
  const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31
  const closes = [10_000]
  for (let i = 1; i < 420; i++) closes.push(closes.at(-1) * (1 + (next() - 0.47) * 0.04 + (i % 90 < 30 ? 0.006 : 0)))
  const bars = make(closes, { volume: i => 80_000 + Math.floor(next() * 120_000) })
  const full = strategyTimeline(bars)
  assert.ok(full.some(met => met?.length), 'the series must trigger something, or the check proves nothing')
  for (const length of [150, 233, 301, 419]) assert.deepEqual(strategyTimeline(bars.slice(0, length)), full.slice(0, length), `prefix of ${length}`)
  assert.equal(full.filter(met => met === null).length, 119, 'days before the history is long enough are not judged')
})

test('a signal on the close of day i is filled at the open of day i + 1, never at that close', () => {
  const bars = make(rise())
  const timeline = strategyTimeline(bars)
  const signal = timeline.findIndex((met, i) => i > 119 && met?.includes('uptrend') && !timeline[i - 1].includes('uptrend'))
  assert.ok(signal > 0)
  const result = run(bars)
  assert.equal(result.status, 'ok')
  const [trade] = result.trades
  assert.equal(trade.entryDate, bars[signal + 1].date)
  assert.equal(trade.entryPrice, bars[signal + 1].open)
  assert.notEqual(trade.entryPrice, bars[signal].close)
  assert.equal(trade.open, true, 'still held on the last bar')
  assert.equal(result.metrics.trades, 0, 'an open position is not a completed trade')
  assert.equal(result.metrics.openTrades, 1)
})

test('slippage and fees move the fill against the trader and whole shares are bought', () => {
  const bars = make(rise())
  const costly = { feePercent: 0.1, taxPercent: 0.2, slippagePercent: 0.5, capital: 1_000_000 }
  const result = run(bars, { ...costly, exitOnRelease: true, maxHoldDays: 20 })
  const [trade] = result.trades
  const signalOpen = bars.find(bar => bar.date === trade.entryDate).open
  near(trade.entryPrice, signalOpen * 1.005)
  assert.equal(trade.shares, Math.floor(1_000_000 / (trade.entryPrice * 1.001)))
  assert.equal(trade.exitReason, 'hold-days')
  const exitOpen = bars.find(bar => bar.date === trade.exitDate).open
  near(trade.exitPrice, exitOpen * 0.995)
  const cost = trade.shares * trade.entryPrice * 1.001, proceeds = trade.shares * trade.exitPrice * (1 - 0.001 - 0.002)
  near(trade.pnl, proceeds - cost, 1e-4)
  near(result.metrics.finalEquity, 1_000_000 - cost + proceeds, 1e-4)
  assert.equal(result.metrics.trades, 1)
})

test('a gap through the stop fills at the next open, not at the stop price', () => {
  const closes = rise(150, 130)
  closes.push(9_000, 8_600, 8_600)
  const bars = make(closes, { open: (close, i) => i === closes.length - 2 ? 8_500 : close })
  const result = run(bars, { stopLossPercent: 5 })
  const [trade] = result.trades
  assert.equal(trade.exitReason, 'stop')
  assert.equal(trade.exitDate, bars.at(-2).date)
  assert.equal(trade.exitPrice, 8_500)
  assert.ok(trade.exitPrice < trade.entryPrice * 0.95, 'the fill is worse than the stop level')
  assert.equal(result.metrics.trades, 1)
  assert.ok(result.metrics.returnPercent < 0)
})

test('a take profit is judged on the close and filled at the next open', () => {
  const bars = make(rise())
  const result = run(bars, { takeProfitPercent: 10 })
  const [trade] = result.trades
  assert.equal(trade.exitReason, 'take')
  const decided = bars.findIndex(bar => bar.date === trade.exitDate) - 1
  assert.ok(bars[decided].close >= trade.entryPrice * 1.1 && bars[decided - 1].close < trade.entryPrice * 1.1)
  assert.equal(trade.exitPrice, bars[decided + 1].open)
})

test('a signal on the last bar is pending, not a trade', () => {
  const closes = [...Array(200).fill(10_000), 10_000, 10_000]
  closes[closes.length - 1] = 13_000
  const bars = make(closes, { volume: i => i === closes.length - 1 ? 400_000 : 100_000 })
  const result = run(bars, { strategy: 'volume' })
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.pending, { side: 'buy', reason: 'signal', signalDate: bars.at(-1).date })
  assert.equal(result.trades.length, 0)
  assert.equal(result.metrics.returnPercent, 0)
})

test('a signal already on at the start of the window is not entered in "new" mode but is in "met" mode', () => {
  const bars = make(rise(150, 150))
  const late = run(bars, { period: '3M' })
  assert.equal(late.trades.length, 0)
  const any = run(bars, { period: '3M', entryMode: 'met' })
  assert.equal(any.trades[0].entryDate, bars[bars.findIndex(bar => bar.date === any.window.from) + 1].date, 'judged on the first day, bought at the next open')
})

test('return, drawdown, annualised return and monthly figures match hand calculations', () => {
  near(maxDrawdown([100, 120, 90, 110, 130]), -25)
  near(maxDrawdown([100, 101, 102]), 0)
  near(annualized(100, 121, '2025-01-01', '2026-01-01'), 21)
  near(annualized(100, 110, '2025-01-01', '2025-07-02'), ((1.1) ** (365 / 182) - 1) * 100)
  const bars = make(rise())
  const result = run(bars)
  const { curve, metrics, monthly } = result
  near(metrics.returnPercent, (curve.at(-1).equity / 1_000_000 - 1) * 100)
  near(metrics.maxDrawdownPercent, maxDrawdown(curve.map(point => point.equity)))
  assert.equal(curve[0].equity, 1_000_000)
  assert.equal(curve[0].date, result.window.baseline)
  const compounded = monthly.reduce((product, month) => product * (1 + month.percent / 100), 1)
  near((compounded - 1) * 100, metrics.returnPercent, 1e-6)
  assert.equal(result.hold[0].equity, 1_000_000)
  const base = bars.findIndex(bar => bar.date === result.window.baseline)
  const bought = Math.floor(1_000_000 / bars[base + 2].open)
  near(result.hold.at(-1).equity, 1_000_000 - bought * bars[base + 2].open + bought * bars.at(-1).close, 1e-6)
})

test('Sharpe is the annualised mean over the standard deviation of daily returns, and absent when nothing varies', () => {
  const flat = run(make(Array(300).fill(10_000)))
  assert.equal(flat.metrics.sharpe, null)
  assert.equal(flat.metrics.returnPercent, 0)
  assert.equal(flat.metrics.winRatePercent, null)
  assert.equal(flat.metrics.payoff, null)
  const result = run(make(rise()))
  const returns = result.curve.slice(1).map((point, i) => point.equity / result.curve[i].equity - 1)
  const average = returns.reduce((a, b) => a + b, 0) / returns.length
  const deviation = Math.sqrt(returns.reduce((a, b) => a + (b - average) ** 2, 0) / (returns.length - 1))
  near(result.metrics.sharpe, average / deviation * Math.sqrt(252), 1e-9)
})

test('win rate and payoff count completed trades only', () => {
  // Rise, fall, rise: two completed entries under the release exit.
  const closes = [...Array(100).fill(10_000), ...Array.from({ length: 70 }, (_, i) => 10_000 + (i + 1) * 60), ...Array.from({ length: 70 }, (_, i) => 14_200 - (i + 1) * 70),
    ...Array.from({ length: 110 }, (_, i) => 9_300 + (i + 1) * 70), ...Array.from({ length: 40 }, (_, i) => 17_000 - (i + 1) * 120)]
  const result = run(make(closes), { entryMode: 'met' })
  const { metrics, trades } = result
  assert.ok(trades.length >= 2, 'the series is built to trade twice or more')
  const closed = trades.filter(trade => !trade.open)
  assert.equal(metrics.trades, closed.length)
  assert.equal(metrics.wins + metrics.losses <= closed.length, true)
  near(metrics.realizedPnl, closed.reduce((sum, trade) => sum + trade.pnl, 0), 1e-6)
  if (metrics.wins && metrics.losses) near(metrics.payoff, metrics.avgWin / Math.abs(metrics.avgLoss))
})

test('the same input always gives the same result, and the result names the versions and data day it used', () => {
  const bars = make(rise())
  const first = run(bars, { feePercent: 0.015, slippagePercent: 0.1 })
  const second = run(structuredClone(bars), { feePercent: 0.015, slippagePercent: 0.1 })
  assert.deepEqual(first, second)
  assert.equal(first.data.lastDate, bars.at(-1).date)
  assert.deepEqual(first.version, { backtest: backtestConfig.version, discovery: 2 })
})

test('too little history, a price-basis break and bad input are refused, not shown as zero trades', () => {
  assert.deepEqual(run(make(rise(40, 40))), { status: 'unavailable', reason: 'insufficient-history', sessions: 80, basisBreak: null })
  const split = rise(150, 150)
  for (let i = 200; i < split.length; i++) split[i] /= 2.5
  const bars = make(split)
  const korea = runBacktest(bars, { market: 'KR', strategy: 'uptrend', period: '1Y' })
  assert.equal(korea.status, 'unavailable')
  assert.equal(korea.reason, 'price-basis-break')
  assert.equal(korea.basisBreak, dateOf(200))
  assert.equal(run(bars).status, 'ok', 'adjusted prices (US) are not cut')
  assert.equal(run(make(rise()).map((bar, i) => i === 5 ? { ...bar, close: NaN } : bar)).reason, 'invalid-bars')
  assert.equal(run([...make(rise()), { ...make(rise())[10] }]).reason, 'invalid-bars')
  assert.deepEqual(runBacktest([], { market: 'KR', strategy: 'nope', period: '1Y' }), { status: 'unavailable', reason: 'invalid-params', field: 'strategy' })
  for (const [patch, field] of [[{ capital: 5 }, 'capital'], [{ feePercent: -1 }, 'feeBuyPercent'], [{ stopLossPercent: 0.1 }, 'stopLossPercent'], [{ period: '2Y' }, 'period'], [{ market: 'JP' }, 'market']]) {
    assert.equal(normalizeParams({ market: 'KR', strategy: 'uptrend', period: '6M', ...patch }).field, field)
  }
  assert.equal(normalizeParams({ market: 'US', strategy: 'uptrend', period: '6M' }).ok, true, 'the US default capital is inside its own range')
  assert.deepEqual(normalizeParams({ market: 'KR', strategy: 'uptrend', period: '6M' }).params.taxSchedule, [{ from: '0000-01-01', percent: null }], 'no tax rate is assumed')
})

test('a window longer than the history is shortened and says so', () => {
  const result = run(make(rise(150, 110)))
  assert.equal(result.status, 'ok')
  assert.equal(result.window.shortened, true)
  assert.equal(result.window.requestedSessions, 252)
  assert.equal(result.window.sessions, 260 - 119)
})

test('a benchmark is aligned to the run, and refused when it does not cover the same days', () => {
  const result = run(make(rise()))
  const points = result.curve.map((point, i) => ({ at: point.date, value: 2_000 + i }))
  const aligned = alignBenchmark(points, result)
  assert.equal(aligned.curve.length, result.curve.length)
  assert.equal(aligned.curve[0].equity, 1_000_000)
  near(aligned.returnPercent, (points.at(-1).value / points[0].value - 1) * 100)
  assert.equal(alignBenchmark(points.slice(1), result), null, 'starts after the baseline')
  assert.equal(alignBenchmark(points.slice(0, -3), result), null, 'ends before the last day')
  assert.equal(alignBenchmark(undefined, result), null)
})

test('the run does not read order, portfolio or settlement code', async () => {
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('./backtest-engine-provider.mjs', import.meta.url), 'utf8')
  const imports = [...source.matchAll(/^import .* from '(.+)'/gm)].map(match => match[1])
  assert.deepEqual(imports, ['./discovery-signals-provider.mjs', './strategy-rules-provider.mjs'])
  const rules = await readFile(new URL('./strategy-rules-provider.mjs', import.meta.url), 'utf8')
  assert.deepEqual([...rules.matchAll(/^import .* from '(.+)'/gm)], [], 'the shared rules import nothing')
})

// ---- v3.24.1: costs by side, dated tax, halts, comparison, split windows, won conversion ----
const startOn = (iso, length = 300) => Array.from({ length }, (_, i) => new Date(Date.parse(iso) + i * 864e5).toISOString().slice(0, 10))
const rebase = (bars, iso) => { const dates = startOn(iso, bars.length); return bars.map((bar, i) => ({ ...bar, date: dates[i] })) }
const kr = (bars, extra = {}) => runBacktest(bars, { market: 'KR', strategy: 'uptrend', period: '1Y', capital: 100_000_000, ...free, ...extra })

test('the sales tax follows the sale date: the official 2025 and 2026 rates apply on their own days and an unknown period is reported, not guessed', () => {
  assert.deepEqual(koreanTaxSchedule.KOSPI.map(entry => [entry.from, entry.percent]), [['0000-01-01', null], ['2025-01-01', 0.15], ['2026-01-01', 0.20]])
  assert.deepEqual(koreanTaxSchedule.KOSDAQ.map(entry => [entry.from, entry.percent]), [['0000-01-01', null], ['2025-01-01', 0.15], ['2026-01-01', 0.20]])
  assert.equal(taxScheduleFor('ETF'), null, 'products without an official schedule here have none')
  assert.match(koreanTaxSchedule.source, /증권거래세법 시행령 제5조/)
  const across = kr(rebase(make(rise(150, 150)), '2025-06-01'), { entryMode: 'met', maxHoldDays: 5, taxSchedule: taxScheduleFor('KOSDAQ') })
  const sales = across.trades.filter(trade => !trade.open)
  assert.ok(sales.some(trade => trade.exitDate < '2026-01-01') && sales.some(trade => trade.exitDate >= '2026-01-01'), 'the run crosses the 2026 change')
  for (const trade of sales) assert.equal(trade.taxPercent, trade.exitDate >= '2026-01-01' ? 0.20 : 0.15)
  const [trade] = sales
  near(trade.pnl, trade.shares * trade.exitPrice * (1 - 0.0015) - trade.shares * trade.entryPrice, 1e-3)
  assert.equal(across.costs.tax, 'applied')
  const before = kr(rebase(make(rise(150, 150)), '2024-05-01'), { entryMode: 'met', maxHoldDays: 5, taxSchedule: taxScheduleFor('KOSPI') })
  assert.equal(before.costs.tax, 'partial')
  assert.ok(before.costs.unknownTaxSales > 0)
  assert.ok(before.trades.filter(trade => !trade.open && trade.exitDate < '2025-01-01').every(trade => trade.taxPercent === null))
  assert.equal(runBacktest(make(rise()), { market: 'KR', strategy: 'uptrend', period: '1Y', capital: 100_000_000 }).costs.tax, 'none', 'no rate given: none is applied and the result says so')
  assert.equal(kr(make(rise())).costs.tax, 'applied', 'an explicit 0% is a given rate')
})

test('buy and sell fees and slippage are set apart, and a fill never leaves the day\'s range', () => {
  const bars = make(rise())
  const result = run(bars, { feeBuyPercent: 0.2, feeSellPercent: 0, slipBuyPercent: 1, slipSellPercent: 0, maxHoldDays: 10 })
  const [trade] = result.trades
  const entry = bars.find(bar => bar.date === trade.entryDate), exit = bars.find(bar => bar.date === trade.exitDate)
  near(trade.entryPrice, entry.open * 1.01)
  assert.equal(trade.exitPrice, exit.open, 'no sell slippage was asked for')
  assert.equal(trade.shares, Math.floor(1_000_000 / (trade.entryPrice * 1.002)))
  const pinned = bars.map(bar => ({ ...bar, high: bar.open, low: bar.open }))
  const capped = run(pinned, { slipBuyPercent: 5, slipSellPercent: 5, maxHoldDays: 10 })
  for (const filled of capped.trades) {
    const day = pinned.find(bar => bar.date === filled.entryDate)
    assert.equal(filled.entryPrice, day.open, 'a buy cannot fill above the day high')
    if (!filled.open) assert.equal(filled.exitPrice, pinned.find(bar => bar.date === filled.exitDate).open, 'a sale cannot fill below the day low')
  }
})

test('a day without volume fills nothing: a buy is dropped and a sale waits for the next traded day', () => {
  const bars = make(rise())
  const timeline = strategyTimeline(bars)
  const signal = timeline.findIndex((met, i) => i > 119 && met?.includes('uptrend') && !timeline[i - 1].includes('uptrend'))
  const halted = bars.map((bar, i) => i === signal + 1 ? { ...bar, volume: 0 } : bar)
  const dropped = run(halted)
  assert.ok(dropped.skipped.some(item => item.reason === 'halt' && item.date === bars[signal + 1].date))
  assert.equal(dropped.trades.length, 0, 'the signal was not carried over to the next day')
  const held = run(bars, { maxHoldDays: 5 })
  const exitDay = bars.findIndex(bar => bar.date === held.trades[0].exitDate)
  const waited = run(bars.map((bar, i) => i === exitDay ? { ...bar, volume: 0 } : bar), { maxHoldDays: 5 })
  assert.equal(waited.trades[0].exitDate, bars[exitDay + 1].date)
})

test('a stop can trigger on the very close of the entry day and is filled at the next open', () => {
  const bars = make(rise())
  const timeline = strategyTimeline(bars)
  const signal = timeline.findIndex((met, i) => i > 119 && met?.includes('uptrend') && !timeline[i - 1].includes('uptrend'))
  const crashed = bars.map((bar, i) => i === signal + 1 ? { ...bar, close: bar.open * 0.9, low: bar.open * 0.89 } : bar)
  const [trade] = run(crashed, { stopLossPercent: 5 }).trades
  assert.equal(trade.entryDate, bars[signal + 1].date)
  assert.equal(trade.exitDate, bars[signal + 2].date)
  assert.equal(trade.exitReason, 'stop')
  assert.equal(trade.days, 1)
})

test('every strategy and buy and hold are compared on one window with the same costs, and buy and hold pays its costs', () => {
  const bars = make(rise())
  const comparison = compareStrategies(bars, { market: 'US', strategy: 'uptrend', period: '1Y', capital: 1_000_000, ...free })
  assert.deepEqual(comparison.rows.map(row => row.id), ['uptrend', 'reversal', 'pullback', 'volume', 'breakout', 'oversold', 'composite', 'hold'])
  const single = run(bars)
  assert.deepEqual(comparison.rows[0].metrics, single.metrics)
  assert.deepEqual(comparison.rows.at(-1).metrics, single.holdMetrics)
  assert.deepEqual(comparison.window, single.window)
  const costly = compareStrategies(bars, { market: 'US', strategy: 'uptrend', period: '1Y', capital: 1_000_000, feePercent: 1, slippagePercent: 1 })
  assert.ok(costly.rows.at(-1).metrics.finalEquity < comparison.rows.at(-1).metrics.finalEquity)
  assert.equal(compareStrategies(make(rise(40, 40)), { market: 'US', strategy: 'uptrend', period: '1Y' }).reason, 'insufficient-history')
})

test('the validation part is an independent run that starts flat and the analysis part never sees a later bar', () => {
  const bars = make(rise(150, 250))
  const input = { market: 'US', strategy: 'uptrend', period: '1Y', capital: 1_000_000, entryMode: 'met', ...free }
  const split = splitBacktest(bars, input, 30)
  assert.equal(split.status, 'ok')
  assert.equal(split.analysis.window.sessions + split.validation.window.sessions, 252)
  assert.equal(split.validation.window.sessions, Math.round(252 * 0.3))
  assert.ok(split.analysis.window.to < split.validation.window.from, 'the two parts do not overlap')
  assert.deepEqual(split.validation, runBacktest(bars, { ...input, sessions: split.validation.window.sessions }))
  assert.equal(split.validation.curve[0].equity, 1_000_000, 'validation starts with the full capital, not the analysis result')
  const changedLate = bars.map((bar, i) => i >= bars.length - split.validation.window.sessions ? { ...bar, close: bar.close * 0.5, open: bar.open * 0.5, high: bar.high * 0.5, low: bar.low * 0.5 } : bar)
  assert.deepEqual(splitBacktest(changedLate, input, 30).analysis, split.analysis)
  assert.equal(splitBacktest(bars, input, 5).field, 'validationPercent')
})

test('dollar results are converted with the last rate on or before each day, never a later one, and refused where rates are missing', () => {
  const curve = [{ date: '2026-03-02', equity: 100 }, { date: '2026-03-03', equity: 100 }, { date: '2026-03-04', equity: 100 }, { date: '2026-03-05', equity: 110 }]
  const rates = [{ at: '2026-02-27', value: 1300 }, { at: '2026-03-04', value: 1400 }]
  const won = curveInWon(curve, rates)
  assert.deepEqual(won.map(point => point.rate), [1300, 1300, 1400, 1400])
  assert.deepEqual(won.map(point => point.equity), [130_000, 130_000, 140_000, 154_000])
  const summary = wonSummary(won)
  near(summary.returnPercent, (154_000 / 130_000 - 1) * 100)
  near(summary.maxDrawdownPercent, 0)
  assert.equal(summary.startRate, 1300)
  assert.equal(summary.finalRate, 1400)
  near(wonSummary(curveInWon(curve.map(point => ({ ...point, equity: 100 })), rates)).returnPercent, (1400 / 1300 - 1) * 100)
  assert.equal(curveInWon(curve, [{ at: '2026-03-03', value: 1300 }]), null, 'no rate on or before the first day')
  assert.equal(curveInWon(curve, [{ at: '2026-02-01', value: 1300 }]), null, 'the only rate is older than a week')
  assert.equal(curveInWon(curve, undefined), null)
  assert.equal(sharpeOf([100]), null)
})

test('the shared buy and sell rules: a fresh signal or a met one buys, and exits follow one fixed priority', () => {
  assert.equal(entryDecision({ metNow: true, metBefore: false, entryMode: 'new' }), true)
  assert.equal(entryDecision({ metNow: true, metBefore: true, entryMode: 'new' }), false)
  assert.equal(entryDecision({ metNow: true, metBefore: null, entryMode: 'new' }), false, 'an unjudged day before is not a fresh signal')
  assert.equal(entryDecision({ metNow: true, metBefore: true, entryMode: 'met' }), true)
  assert.equal(entryDecision({ metNow: false, metBefore: false, entryMode: 'met' }), false)
  const all = { move: -0.2, held: 30, metNow: false, exitOnRelease: true, stop: 5, take: 10, maxHold: 20 }
  assert.equal(exitDecision(all), 'stop')
  assert.equal(exitDecision({ ...all, stop: null }), 'release', 'a loss is not a take profit')
  assert.equal(exitDecision({ ...all, move: 0.2 }), 'take')
  assert.equal(exitDecision({ ...all, move: 0.01, metNow: true }), 'hold-days')
  assert.equal(exitDecision({ ...all, move: 0.01, metNow: true, maxHold: null, stop: null, take: null }), null)
})

test('a short history shrinks both parts of a split together, so the validation share stays what was asked', () => {
  const bars = make(rise(150, 90))
  const input = { market: 'US', strategy: 'uptrend', period: '1Y', capital: 1_000_000, ...free }
  const split = splitBacktest(bars, input, 30)
  assert.equal(split.status, 'ok')
  const covered = bars.length - 119
  assert.equal(split.analysis.window.sessions + split.validation.window.sessions, covered)
  assert.equal(split.validation.window.sessions, Math.round(covered * 0.3))
  assert.equal(split.analysis.window.shortened, false)
})
