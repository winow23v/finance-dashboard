import assert from 'node:assert/strict'
import test from 'node:test'
import { strategyTimeline } from './discovery-signals-provider.mjs'
import { alignBenchmark, annualized, backtestConfig, defaultCosts, maxDrawdown, normalizeParams, runBacktest } from './backtest-engine.mjs'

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
  near(result.hold.at(-1).equity, 1_000_000 * bars.at(-1).close / bars[bars.findIndex(bar => bar.date === result.window.baseline)].close)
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
  assert.deepEqual(first.version, { backtest: backtestConfig.version, discovery: 1 })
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
  for (const [patch, field] of [[{ capital: 5 }, 'capital'], [{ feePercent: -1 }, 'feePercent'], [{ stopLossPercent: 0.1 }, 'stopLossPercent'], [{ period: '2Y' }, 'period'], [{ market: 'JP' }, 'market']]) {
    assert.equal(normalizeParams({ market: 'KR', strategy: 'uptrend', period: '6M', ...patch }).field, field)
  }
  assert.equal(normalizeParams({ market: 'US', strategy: 'uptrend', period: '6M' }).ok, true, 'the US default capital is inside its own range')
  assert.equal(normalizeParams({ market: 'KR', strategy: 'uptrend', period: '6M' }).params.taxPercent, defaultCosts.KR.taxPercent)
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
  const source = await readFile(new URL('./backtest-engine.mjs', import.meta.url), 'utf8')
  const imports = [...source.matchAll(/^import .* from '(.+)'/gm)].map(match => match[1])
  assert.deepEqual(imports, ['./discovery-signals-provider.mjs'])
})
