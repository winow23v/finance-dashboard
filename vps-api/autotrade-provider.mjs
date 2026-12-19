// Paper auto-trading: a server-side practice account that follows the backtest's strategy rules. Owner only. No broker order is
// ever sent: every fill is a practice booking made by the database (finance_auto_* functions) at a price this module read from the
// already collected daily bars. Nothing here calls an outside service.
//
// The rules are the backtest's, not copies: the strategy conditions are `strategyTimeline` (the auto-discovery tests), the buy and
// sell decisions are `entryDecision` / `exitDecision` (strategy-rules-provider.mjs), and the fill price and sale tax are the backtest's
// (the next session's open, slippage never outside the day's range; the tax schedule of the board on the fill day).
//
// One pass, safe to repeat at any time (restart, two runners, a retry): fills first, then the valuation, then signals.
//  1. A planned order is filled at the open of the first session after its signal day, once that session's bar exists.
//  2. The account is valued at the latest confirmed close.
//  3. Signals are judged on the latest confirmed close only, and become orders for the next session. An order is unique per
//     (account, signal day, symbol, side) in the database, so a repeated pass places and fills nothing twice.
// New orders stop (and say why) when the data is behind, partial or invalid. A paused or stopped account is refused by the database
// itself inside its own transaction, so an emergency stop takes effect even in the middle of a pass.
import { ProviderError } from './public-provider.mjs'
import { uuidPattern } from './membership-provider.mjs'
import { backtestConfig, defaultCapital, taxScheduleFor } from './backtest-engine-provider.mjs'
import { strategies, strategyTimeline } from './discovery-signals-provider.mjs'
import { entryDecision, exitDecision } from './strategy-rules-provider.mjs'
import { createKrxCalendar } from './krx-calendar-provider.mjs'
import { newYorkDay, nextTradingOpen, seoulDay, tradingWindows } from './challenge-schedule-provider.mjs'

export const autoConfig = Object.freeze({
  // Judged candidates per pass: the discovery list is sorted by traded value, the rest is not looked at.
  maxCandidates: 60,
  minBars: 121,
})
const strategyIds = new Set(strategies.map(strategy => strategy.id))
const symbolPattern = { KR: /^[0-9A-Z]{6}$/, US: /^[A-Z][A-Z0-9.-]{0,9}$/ }
const isNumber = value => typeof value === 'number' && Number.isFinite(value)
const within = (value, [low, high]) => isNumber(value) && value >= low && value <= high
const optional = (value, range) => value === null || value === undefined ? null : within(value, range) ? value : undefined
const round8 = value => Math.round(value * 1e8) / 1e8

/** Validated account settings with every default filled in, or the name of the first invalid field. */
export function normalizeAccount(input) {
  const { limits } = backtestConfig
  const market = input?.market
  if (market !== 'KR' && market !== 'US') return { ok: false, field: 'market' }
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 60) return { ok: false, field: 'name' }
  if (!Array.isArray(input.strategies) || !input.strategies.length || input.strategies.length > strategyIds.size
    || new Set(input.strategies).size !== input.strategies.length || !input.strategies.every(id => strategyIds.has(id))) return { ok: false, field: 'strategies' }
  let symbols = null
  if (input.symbols !== null && input.symbols !== undefined) {
    if (!Array.isArray(input.symbols) || !input.symbols.length || input.symbols.length > 100
      || !input.symbols.every(symbol => typeof symbol === 'string' && symbolPattern[market].test(symbol)) || new Set(input.symbols).size !== input.symbols.length) return { ok: false, field: 'symbols' }
    symbols = input.symbols
  }
  const spec = {
    name: input.name.trim(), market, strategies: input.strategies, symbols,
    initialCash: input.initialCash ?? defaultCapital[market],
    maxPerSymbol: input.maxPerSymbol, maxPositions: input.maxPositions ?? 5,
    stopLossPercent: optional(input.stopLossPercent, limits.stop), takeProfitPercent: optional(input.takeProfitPercent, limits.take),
    maxHoldDays: optional(input.maxHoldDays, limits.hold),
    exitOnRelease: input.exitOnRelease ?? true, entryMode: input.entryMode ?? 'new',
    feeBuyPercent: input.feeBuyPercent ?? 0, feeSellPercent: input.feeSellPercent ?? 0, slipBuyPercent: input.slipBuyPercent ?? 0, slipSellPercent: input.slipSellPercent ?? 0,
    maxOrdersPerDay: input.maxOrdersPerDay ?? 10,
  }
  if (!within(spec.initialCash, limits.capital[market])) return { ok: false, field: 'initialCash' }
  if (!within(spec.maxPerSymbol, [limits.capital[market][0], spec.initialCash])) return { ok: false, field: 'maxPerSymbol' }
  if (!(Number.isInteger(spec.maxPositions) && spec.maxPositions >= 1 && spec.maxPositions <= 20)) return { ok: false, field: 'maxPositions' }
  for (const field of ['stopLossPercent', 'takeProfitPercent', 'maxHoldDays']) if (spec[field] === undefined) return { ok: false, field }
  if (spec.maxHoldDays !== null && !Number.isInteger(spec.maxHoldDays)) return { ok: false, field: 'maxHoldDays' }
  for (const field of ['feeBuyPercent', 'feeSellPercent', 'slipBuyPercent', 'slipSellPercent']) if (!within(spec[field], limits.percent)) return { ok: false, field }
  if (!(Number.isInteger(spec.maxOrdersPerDay) && spec.maxOrdersPerDay >= 1 && spec.maxOrdersPerDay <= 50)) return { ok: false, field: 'maxOrdersPerDay' }
  if (spec.entryMode !== 'new' && spec.entryMode !== 'met') return { ok: false, field: 'entryMode' }
  if (typeof spec.exitOnRelease !== 'boolean') return { ok: false, field: 'exitOnRelease' }
  return { ok: true, spec }
}

const sound = bars => Array.isArray(bars) && bars.length > 0 && bars.every((bar, i) => typeof bar?.date === 'string'
  && [bar.open, bar.high, bar.low, bar.close].every(value => isNumber(value) && value > 0) && bar.high >= bar.low && isNumber(bar.volume) && bar.volume >= 0
  && (i === 0 || bar.date > bars[i - 1].date))

/** The fill price of the backtest: the open, moved against the trader by the slippage, never outside the day's range. */
export function fillPrice(side, bar, account) {
  return side === 'buy'
    ? Math.min(bar.open * (1 + account.slipBuyPercent / 100), bar.high)
    : Math.max(bar.open * (1 - account.slipSellPercent / 100), bar.low)
}

/** The sale tax percent of a Korean board on a date, or null when no official rate is known (the backtest counts those as untaxed). */
export function saleTaxPercent(market, board, date) {
  if (market !== 'KR') return 0
  const schedule = board ? taxScheduleFor(board) : null
  let found = null
  for (const entry of schedule ?? []) if (entry.from <= date) found = entry.percent
  return found
}

/** The bars after the last price-basis break (a daily move past the backtest's limit), as the backtest cuts unadjusted series. */
export function afterBasisBreak(bars) {
  let from = 0
  for (let i = 1; i < bars.length; i++) if (Math.abs(bars[i].close / bars[i - 1].close - 1) > backtestConfig.basisJump) from = i
  return from ? bars.slice(from) : bars
}
/** The first day of the series after its last price-basis break, or null when there is none. */
export function basisBreakDate(bars) {
  const rest = afterBasisBreak(bars)
  return rest.length < bars.length ? rest[0].date : null
}

/**
 * Whether the stored entry price still sits on the same price basis as the bars (a split or a large adjustment would move the
 * whole history away from what was paid). The entry day's range, with the slippage and rounding room, must contain the entry price.
 */
export function sameBasis(bars, position, breakDate = null) {
  // A position entered before the series' last basis break was paid for on the old basis, whether or not its entry bar was cut away.
  if (breakDate && position.entryDate < breakDate) return false
  const bar = bars.find(item => item.date === position.entryDate)
  return !bar || (position.avgPrice >= bar.low * 0.9 && position.avgPrice <= bar.high * 1.1)
}

/**
 * What the strategy says on the latest bar of a series: 'buy' or 'sell' with its reason, or null. A pure function of the bars
 * and the position, so it answers exactly what the backtest's loop asks on that bar.
 */
export function judge(account, bars, position) {
  const timeline = strategyTimeline(bars)
  const i = bars.length - 1
  const met = k => timeline[k]?.some(id => account.strategies.includes(id)) ?? false
  const metNow = met(i)
  if (!position) {
    const metBefore = timeline[i - 1] === null ? null : met(i - 1)
    return entryDecision({ metNow, metBefore, entryMode: account.entryMode }) ? { side: 'buy', reason: 'signal' } : null
  }
  // An entry day that has left the history (a rolling window, a truncated series) only means the holding days are unknown: the
  // price rules still apply, so a stop is never skipped for want of the entry bar.
  const entry = bars.findIndex(bar => bar.date === position.entryDate)
  // A series too short to judge the strategy (timeline null) is "cannot judge", not "signal released": only the price and
  // holding-day rules may sell then.
  const reason = exitDecision({ move: bars[i].close / position.avgPrice - 1, held: entry < 0 ? 0 : i - entry, metNow, exitOnRelease: account.exitOnRelease && timeline[i] !== null,
    stop: account.stopLossPercent, take: account.takeProfitPercent, maxHold: account.maxHoldDays })
  return reason ? { side: 'sell', reason } : null
}

/**
 * The trading day right after a signal day, from the exchange calendar; null when the calendar does not say. A buy is judged on that
 * session only: a halted day leaves no bar in the history, so "the first bar after the signal" could be a later session.
 */
export function nextSessionDay(market, signalDate, calendar) {
  const open = nextSessionOpen(market, signalDate, calendar)
  return open === null ? null : (market === 'US' ? newYorkDay : seoulDay)(open)
}
/** The instant that session opens (the price an order for the signal day is filled at), or null when the calendar does not say. */
export function nextSessionOpen(market, signalDate, calendar) {
  // The first window can be extended hours; the daily bar's open, which fills use, is the regular session's.
  const first = nextTradingOpen(market, Date.parse(signalDate + 'T23:00:00Z'), calendar)
  if (first === null) return null
  const regular = tradingWindows(market, (market === 'US' ? newYorkDay : seoulDay)(first), calendar).find(window => window.phase === 'regular')
  return regular ? regular.open : null
}

/**
 * The runner. `load(market, symbol)` returns { name, exchange, board, bars } or { reason }; `candidates(market)` returns
 * { status, tradingDate, partial, rows: [{ s, x, n, strategies: [{ id, st }] }] } or null. Both read what is already collected.
 */
export function createAutoTrader({ membership, load, candidates, calendar = createKrxCalendar(), nextSession = (market, date) => nextSessionDay(market, date, calendar), nextOpen = (market, date) => nextSessionOpen(market, date, calendar),
  clock = Date.now, log = () => {}, maxCandidates = autoConfig.maxCandidates }) {
  const call = (operation, args) => membership.autotrade(operation, args)
  let running

  async function passFor(account, cache) {
    const started = clock()
    const run = { at: new Date(started).toISOString(), date: null, status: 'ok', filled: 0, held: 0, planned: { buy: 0, sell: 0 }, declined: [], notes: [], symbols: 0, examined: 0, judged: 0 }
    const get = async symbol => {
      const key = account.market + ':' + symbol
      if (!cache.has(key)) {
        const data = await Promise.resolve(load(account.market, symbol)).catch(() => ({ reason: 'failed' }))
        // Korean closes are unadjusted: the series stops at its last price-basis break, as in the backtest.
        if (account.market === 'KR' && !data.reason && sound(data.bars)) {
          // The later of the last price-basis break and the first bar after a halted gap (what happened across it is unknown).
          const jump = basisBreakDate(data.bars)
          const breakDate = [jump, typeof data.gapBefore === 'string' ? data.gapBefore : null].filter(Boolean).sort().at(-1) ?? null
          cache.set(key, { ...data, breakDate, bars: afterBasisBreak(data.bars) })
        } else cache.set(key, data)
      }
      return cache.get(key)
    }
    const usable = data => data && !data.reason && sound(data.bars)
    // The close a trade of that day would be compared with: the real one when the series is adjusted for dividends.
    const realClose = (data, bar) => data.execBars?.find(item => item.date === bar.date)?.close ?? bar.close

    // 1. Fills: a planned order waits for the open of the first session after its signal day.
    for (const order of account.mode === 'paper' ? account.planned : []) {
      const data = await get(order.symbol)
      if (!usable(data)) { run.notes.push('FILL_DATA_UNAVAILABLE'); continue }
      // A sale waits for the first traded session after its signal day; a buy is judged on the first session.
      const bar = data.bars.find(item => item.date > order.signal_date && (order.side === 'buy' || item.volume > 0))
      if (!bar) continue // that session has not been collected yet
      if (order.side === 'buy') {
        const expected = nextSession(account.market, order.signal_date)
        if (expected === null) { run.notes.push('CALENDAR_UNAVAILABLE'); continue }
        // The session after the signal left no bar (a halt): the buy is dropped, never filled on a later session.
        if (bar.date !== expected) { await call('hold', { target: order.id, hold_code: 'HALTED' }); run.held++; continue }
      }
      if (bar.volume === 0) {
        // A halted session: a buy is dropped, a sale waits for the next traded one (as in the backtest).
        if (order.side === 'buy') { await call('hold', { target: order.id, hold_code: 'HALTED' }); run.held++ }
        continue
      }
      // A split or a large adjustment since the entry moves the whole history away from what was paid and leaves the stored share count
      // unchanged: the booking would be wrong in quantity and proceeds, so it is held for the owner to look at.
      const held = account.positions.find(item => item.symbol === order.symbol)
      if (order.side === 'sell' && held && !sameBasis(data.bars, held, data.breakDate)) {
        await call('hold', { target: order.id, hold_code: 'PRICE_BASIS_CHANGED' }); run.held++; run.notes.push('PRICE_BASIS_CHANGED')
        continue
      }
      // The strategy reads adjusted bars; the booking uses the session's real prices. A series with no unadjusted twin of that
      // session cannot be booked, so the order waits.
      let fillBar = bar
      if (data.execBars !== undefined) {
        fillBar = data.execBars?.find(item => item.date === bar.date)
        if (!fillBar || !(fillBar.volume > 0)) { run.notes.push('FILL_DATA_UNAVAILABLE'); continue }
      }
      const price = fillPrice(order.side, fillBar, account)
      const tax = order.side === 'sell' ? saleTaxPercent(account.market, data.board, bar.date) : 0
      if (tax === null) run.notes.push('TAX_UNKNOWN')
      const result = await call('fill', { target: order.id, fill: { date: bar.date, price: round8(price), taxPercent: tax ?? 0 } })
      if (result?.order?.status === 'filled') run.filled++
      else if (result?.error === 'INSUFFICIENT_CASH' || result?.error === 'POSITION_LIMIT' || result?.error === 'ALREADY_HELD' || result?.error === 'OVERSELL') {
        await call('hold', { target: order.id, hold_code: result.error }); run.held++
      } else if (result?.error === 'ACCOUNT_NOT_RUNNING') { run.status = 'stopped'; return run } // paused or stopped meanwhile
    }

    // The state after the fills: what the signals and the valuation work from.
    const fresh = (await call('active'))?.find?.(item => item.id === account.id)
    if (!fresh) { run.status = 'stopped'; return run }
    account = fresh

    // The market's latest confirmed day, from the shared discovery result (the same judgement the screens show).
    const found = await Promise.resolve(candidates(account.market)).catch(() => null)
    run.date = found?.tradingDate ?? null
    const delayed = !found || found.status !== 'available' || found.partial || !run.date
    if (delayed) { run.status = 'data-delayed'; run.notes.push(found?.partial ? 'DATA_PARTIAL' : 'DATA_DELAYED') }

    // 2. Valuation at the latest confirmed close, only when every holding has that close.
    if (!delayed) {
      // A planned order from an earlier day whose bar has not arrived could still fill on or before this day; valuations are never
      // rewritten, so the day waits until those orders are filled, held or cancelled.
      let value = 0, complete = !account.planned.some(order => order.signal_date < run.date)
      for (const position of account.positions) {
        const data = await get(position.symbol)
        const last = usable(data) ? data.bars.at(-1) : null
        if (!last || last.date !== run.date) { complete = false; break }
        // Valuations are never rewritten: a holding whose price basis changed (a split) is not valued until it is reconciled.
        if (!sameBasis(data.bars, position, data.breakDate)) { complete = false; run.notes.push('PRICE_BASIS_CHANGED'); break }
        value += position.quantity * last.close
      }
      if (complete) await call('value', { target: account.id, valuation_day: run.date, holdings_value: round8(value), expected_cash: account.cash })
      else run.notes.push('VALUATION_PENDING')
    }
    if (delayed) return run

    // 3. Signals on the latest confirmed close.
    const plans = []
    const taken = new Set(account.planned.map(order => order.symbol))
    for (const position of account.positions) {
      const data = await get(position.symbol)
      if (!usable(data) || data.bars.at(-1).date !== run.date || data.bars.at(-1).volume === 0) { run.notes.push('HOLDING_DATA_DELAYED'); continue }
      if (taken.has(position.symbol)) continue
      if (!sameBasis(data.bars, position, data.breakDate)) { run.notes.push('PRICE_BASIS_CHANGED'); continue }
      const decision = judge(account, data.bars, { avgPrice: position.avgPrice, entryDate: position.entryDate })
      if (decision) plans.push({ exchange: position.exchange, symbol: position.symbol, name: position.name, side: 'sell', reason: decision.reason, signalDate: run.date, signalClose: realClose(data, data.bars.at(-1)) })
    }
    const holding = new Set(account.positions.map(position => position.symbol))
    const pool = (account.symbols
      ? account.symbols.map(symbol => ({ s: symbol, x: account.market === 'KR' ? 'XKRX' : 'XNAS', n: null }))
      // The cap bounds only what discovery selects; symbols the owner named are all examined (the account allows up to 100).
      : found.rows.filter(row => row.strategies.some(item => item.st !== 'released' && account.strategies.includes(item.id))).slice(0, maxCandidates))
    let available = account.cash - account.planned.filter(order => order.side === 'buy').reduce((sum, order) => sum + (order.budget ?? 0), 0)
    let slots = account.maxPositions - account.positions.length - account.planned.filter(order => order.side === 'buy').length
    for (const row of pool) {
      if (slots <= 0 || holding.has(row.s) || taken.has(row.s)) continue
      const data = await get(row.s)
      run.examined++
      if (!usable(data)) continue
      const last = data.bars.at(-1)
      // Only a series that reached the judged day, long enough, with trading on that day.
      if (last.date !== run.date || last.volume === 0 || data.bars.length < autoConfig.minBars) continue
      run.judged++
      if (judge(account, data.bars, null)?.side !== 'buy') continue
      const budget = Math.min(account.maxPerSymbol, available)
      if (budget < realClose(data, last) * (1 + account.feeBuyPercent / 100)) { run.declined.push({ symbol: row.s, side: 'buy', reason: 'INSUFFICIENT_CASH' }); continue }
      plans.push({ exchange: row.x ?? data.exchange, symbol: row.s, name: data.name ?? row.n ?? row.s, side: 'buy', reason: 'signal', signalDate: run.date, signalClose: realClose(data, last), budget: round8(budget) })
      available -= budget
      slots--
    }
    run.symbols = cache.size
    // Candidates were looked at and not one could be judged: that is not "no signal", and the pass must not read as fine.
    if (run.examined > 0 && run.judged === 0) { run.status = 'data-delayed'; run.notes.push('CANDIDATE_DATA_UNAVAILABLE') }
    // An order is for the open of the session after its signal day. When that open has already passed (an account started during
    // the session, a server that was down), filling it would book a trade before the order existed: it is not placed.
    for (let k = plans.length - 1; k >= 0; k--) {
      const open = nextOpen(account.market, plans[k].signalDate)
      if (open === null || open <= clock()) { run.notes.push(open === null ? 'CALENDAR_UNAVAILABLE' : 'OPEN_ALREADY_PASSED'); plans.splice(k, 1) }
    }
    if (plans.length) {
      const placed = await call('plan', { target: account.id, plans })
      if (placed?.error) run.notes.push(placed.error)
      else {
        run.planned = { buy: plans.filter(plan => plan.side === 'buy').length, sell: plans.filter(plan => plan.side === 'sell').length }
        run.declined.push(...(placed.declined ?? []))
      }
    }
    return run
  }

  async function pass() {
    const accounts = await call('active')
    if (!Array.isArray(accounts)) throw new ProviderError(503, 'AUTOTRADE_UNAVAILABLE')
    const cache = new Map() // one read per symbol and market within a pass
    const summary = { accounts: accounts.length }
    for (const account of accounts) {
      const started = clock()
      let run
      try {
        run = await passFor(account, cache)
      } catch (error) {
        log({ event: 'autotrade-account-failed', code: error?.code ?? 'ERROR' })
        run = { at: new Date(started).toISOString(), date: null, status: 'failed', filled: 0, held: 0, planned: { buy: 0, sell: 0 }, declined: [], notes: [error?.code ?? 'ERROR'], symbols: 0 }
      }
      run.ms = clock() - started
      run.rssMb = Math.round(process.memoryUsage.rss() / 1048576)
      // The pass is recorded on the account for the screen; a stopped account is refused by the database and keeps its record.
      await call('plan', { target: account.id, plans: [], run }).catch(() => {})
    }
    return summary
  }

  return {
    /** One pass. Never overlaps itself; returns null when it failed. */
    run() {
      if (running) return running
      running = pass().catch(error => { log({ event: 'autotrade-pass-failed', code: error?.code ?? 'ERROR' }); return null }).finally(() => { running = undefined })
      return running
    },
    settled: () => running ?? Promise.resolve(),
  }
}

const uuid = { type: 'string', pattern: uuidPattern }
const noQuery = { type: 'object', additionalProperties: false }
const refusalStatus = {
  ACCOUNT_NOT_FOUND: 404, ACCOUNT_EXISTS: 409, ACCOUNT_STOPPED: 409, ACCOUNT_RUNNING: 409, ACCOUNT_NOT_RUNNING: 409, MEMBER_NOT_FOUND: 404,
  INVALID_ACCOUNT: 400, AUTOTRADE_DISABLED: 409,
}
const refuse = (reply, code) => reply.code(refusalStatus[code] ?? 400).send({ code })
const unavailable = () => new ProviderError(503, 'AUTOTRADE_UNAVAILABLE')
const percent = { type: 'number', minimum: 0, maximum: 5 }
const accountBody = {
  type: 'object', additionalProperties: false, required: ['name', 'market', 'strategies', 'initialCash', 'maxPerSymbol', 'maxPositions'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 60 }, market: { enum: ['KR', 'US'] },
    strategies: { type: 'array', minItems: 1, maxItems: 7, items: { enum: [...strategyIds] } },
    symbols: { type: ['array', 'null'], minItems: 1, maxItems: 100, items: { type: 'string', pattern: '^[A-Z0-9][A-Z0-9.-]{0,9}$' } },
    initialCash: { type: 'number', exclusiveMinimum: 0 }, maxPerSymbol: { type: 'number', exclusiveMinimum: 0 }, maxPositions: { type: 'integer', minimum: 1, maximum: 20 },
    stopLossPercent: { type: ['number', 'null'] }, takeProfitPercent: { type: ['number', 'null'] }, maxHoldDays: { type: ['integer', 'null'] },
    exitOnRelease: { type: 'boolean' }, entryMode: { enum: ['new', 'met'] },
    feeBuyPercent: percent, feeSellPercent: percent, slipBuyPercent: percent, slipSellPercent: percent,
    maxOrdersPerDay: { type: 'integer', minimum: 1, maximum: 50 },
  },
}

/**
 * Owner-only routes and the optional timer. `enabled` is the deployment switch (AUTOTRADE_ENABLED=1, off by default): while it is
 * off nothing runs and an account cannot be started; pausing, halting and stopping always work.
 */
export function registerAutoTrading(app, { membership, trader, enabled = false, everyMs = 0, firstMs = 120_000 }) {
  const call = (operation, args) => membership.autotrade(operation, args)
  const access = { access: 'admin' }
  const answered = (reply, result) => {
    if (typeof result?.error === 'string') {
      if (!Object.hasOwn(refusalStatus, result.error)) throw unavailable()
      return refuse(reply, result.error)
    }
    if (!result?.account || typeof result.account.id !== 'string') throw unavailable()
    return { account: result.account }
  }

  app.get('/api/v1/autotrade', { config: access, schema: { querystring: noQuery } }, async request => {
    const result = await call('list', { member_id: request.memberUser.id })
    if (!Array.isArray(result?.accounts)) throw unavailable()
    return { enabled, accounts: result.accounts }
  })

  app.post('/api/v1/autotrade/accounts', { config: access, schema: { querystring: noQuery, body: accountBody } }, async (request, reply) => {
    const checked = normalizeAccount(request.body)
    if (!checked.ok) return reply.code(400).send({ code: 'INVALID_ACCOUNT', field: checked.field })
    return answered(reply, await call('create', { member_id: request.memberUser.id, spec: checked.spec }))
  })

  const accountParams = { type: 'object', required: ['account'], properties: { account: uuid } }
  app.post('/api/v1/autotrade/accounts/:account/:action', {
    config: access, schema: { querystring: noQuery, params: { type: 'object', required: ['account', 'action'],
      properties: { account: uuid, action: { enum: ['start', 'pause', 'halt', 'stop'] } } } },
  }, async (request, reply) => {
    const { action } = request.params
    if (action === 'start' && !enabled) return refuse(reply, 'AUTOTRADE_DISABLED')
    const result = await call('control', { member_id: request.memberUser.id, target: request.params.account, action })
    if (action === 'start') void trader?.run()
    return answered(reply, result)
  })

  // Switching between the verification mode and practice trading is its own explicit step, only while the account is paused.
  app.post('/api/v1/autotrade/accounts/:account/mode', {
    config: access, schema: { querystring: noQuery, params: accountParams, body: { type: 'object', additionalProperties: false, required: ['mode'],
      properties: { mode: { enum: ['dry_run', 'paper'] } } } },
  }, async (request, reply) => answered(reply, await call('control', { member_id: request.memberUser.id, target: request.params.account, action: 'mode', new_mode: request.body.mode })))

  if (trader && enabled && everyMs > 0) {
    let first, timer
    app.addHook('onReady', async () => {
      // The first pass picks up whatever was running before a restart; later passes repeat at a fixed pace.
      first = setTimeout(() => { void trader.run() }, firstMs)
      first.unref()
      timer = setInterval(() => { void trader.run() }, everyMs)
      timer.unref()
    })
    app.addHook('preClose', async () => { clearTimeout(first); clearInterval(timer); await trader.settled() })
  }
}
