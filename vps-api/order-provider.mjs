// Simulated limit orders for the practice account and the investment challenge: member routes and the fill engine.
// The member id is always the verified requester's. Session, expiry, exchange rate and fill price are decided here and
// checked again in the database; a fill price is only ever a quote this server observed. No real order is sent anywhere,
// and the market-data provider is read-only. A strategy runner can place and cancel through the same database functions.
import { ProviderError } from './public-provider.mjs'
import { uuidPattern } from './membership-provider.mjs'
import { createKrxCalendar } from './krx-calendar-provider.mjs'
import { rateForDate } from './portfolio-provider.mjs'
import { quoteMaxAgeMs } from './challenge-provider.mjs'
import { newYorkDay, nextTradingOpen, seoulDay, tradingWindow, tradingWindows, usKnown } from './challenge-schedule-provider.mjs'

const unavailable = () => new ProviderError(503, 'ORDERS_UNAVAILABLE')
const refusalStatus = {
  ACCOUNT_NOT_FOUND: 404, ORDER_NOT_FOUND: 404,
  ACCOUNT_CLOSED: 409, REQUEST_REUSED: 409, CHALLENGE_ENDED: 409, CHALLENGE_ABANDONED: 409, MARKET_NOT_ALLOWED: 409,
  INSUFFICIENT_CASH: 409, OVERSELL: 409, ORDER_LIMIT: 409, ORDER_FILLED: 409, ORDER_EXPIRED: 409, ORDER_CLOSED: 409,
  CALENDAR_UNAVAILABLE: 409, MARKET_CLOSED: 409, QUOTES_NOT_PERMITTED: 403,
  INVALID_ORDER: 400,
  QUOTE_UNAVAILABLE: 503, FX_UNAVAILABLE: 503,
}
const symbolPattern = { KR: /^[0-9A-Z]{6}$/, US: /^[A-Z][A-Z0-9.-]{0,9}$/ }
const defaultExchange = { KR: 'XKRX', US: 'XNAS' }
const currencyOf = market => market === 'US' ? 'USD' : 'KRW'
const iso = value => value === null ? null : new Date(value).toISOString()
const priceSource = 'Toss Securities Open API (last trade)'

const refuse = (reply, code) => reply.code(refusalStatus[code]).send({ code })
function answered(reply, result) {
  if (typeof result?.error === 'string') {
    if (!Object.hasOwn(refusalStatus, result.error)) throw unavailable()
    return refuse(reply, result.error)
  }
  const order = result?.order
  if (!order || typeof order.id !== 'string' || typeof order.status !== 'string') throw unavailable()
  // A request that failed the approval checks is kept as a rejected order; to the caller it is a refusal with its reason.
  if (order.status === 'rejected' && Object.hasOwn(refusalStatus, order.reason ?? '')) return reply.code(refusalStatus[order.reason]).send({ code: order.reason, order })
  return { order }
}

/** End of a day order placed at `time`: the close of the last supported window of that exchange-local day. Null outside a window. */
export function dayOrderWindow(market, time, calendar) {
  const window = tradingWindow(market, time, calendar)
  if (!window) return null
  const day = market === 'US' ? newYorkDay(time) : seoulDay(time)
  const expiresAt = Math.max(...tradingWindows(market, day, calendar).map(item => item.close))
  return { window, expiresAt }
}

/** Earliest trade time that may price a fill in this window (the same rule the challenge market order uses). */
const priceFloor = window => window.phase === 'regular' ? window.open : Math.max(window.open + 1, window.fillFrom ?? 0)

/**
 * The engine: looks at the active orders, asks for one quote per symbol, and asks the database to fill those whose price is met.
 * A missing, stale or failed quote changes nothing: the order simply stays open.
 */
export function createOrderEngine({ membership, toss, rateHistory, mayTrade, calendar = createKrxCalendar(), clock = Date.now,
  quoteMaxAge = quoteMaxAgeMs(), idleMs = 10 * 60_000, retryMs = 30_000, log = () => {} }) {
  const call = (operation, args) => membership.orders(operation, args)
  const ready = () => Boolean(toss?.enabled && toss.configured && typeof toss.quotes === 'function')
  let running
  // After a look that found no active order, the database is left alone until an order is placed here or idleMs has passed.
  let notBefore = 0
  let failures = 0
  let generation = 0

  async function quotesFor(symbols) {
    const found = new Map()
    for (let start = 0; start < symbols.length; start += 100) {
      try {
        for (const row of await toss.quotes(symbols.slice(start, start + 100))) if (row?.symbol) found.set(row.symbol.toUpperCase(), row)
      } catch (error) {
        log({ event: 'order-quote-failed', code: error?.code ?? 'ERROR' })
      }
    }
    return found
  }

  function fillFor(order, row, now) {
    const window = tradingWindow(order.market, now, calendar)
    if (!window || !row) return null
    const observed = Date.parse(row.observedAt ?? '')
    if (!(row.price > 0) || !Number.isFinite(row.price) || row.currency !== currencyOf(order.market) || !Number.isFinite(observed)) return null
    const floor = priceFloor(window)
    if (observed < floor || observed <= Date.parse(order.placedAt) + 5000 || now - observed > quoteMaxAge || observed - now > 5000) return null
    if (order.side === 'buy' ? !(row.price <= order.limitPrice) : !(row.price >= order.limitPrice)) return null
    return { price: row.price, priceSource, priceObservedAt: iso(observed), windowOpen: iso(window.open), windowClose: iso(window.close), priceNotBefore: iso(floor) }
  }

  async function sweep() {
    const seen = generation
    const due = await call('due', { batch: 500 })
    if (!Array.isArray(due)) throw unavailable()
    failures = 0
    if (!due.length) {
      // An order placed while this look was running must not wait for the idle interval.
      notBefore = generation === seen ? clock() + idleMs : 0
      return { active: 0, filled: 0 }
    }
    const open = due.filter(order => mayTrade(order.userId) && tradingWindow(order.market, clock(), calendar))
    const summary = { active: due.length, filled: 0 }
    if (!open.length || !ready()) return summary
    const quotes = await quotesFor([...new Set(open.map(order => order.symbol))].sort())
    // Orders already found unfillable for lack of cash go last, so they cannot use up the freshness of the quotes for the rest.
    open.sort((a, b) => Boolean(a.waitReason) - Boolean(b.waitReason))
    let history
    for (const order of open) {
      let fill = fillFor(order, quotes.get(order.symbol), clock())
      if (!fill) continue
      if (order.market === 'US') {
        history ??= await Promise.resolve().then(rateHistory).catch(() => false)
        const rate = history ? rateForDate(history, seoulDay(clock())) : null
        // No rate, no fill: a dollar order is never booked at an assumed rate.
        if (!rate) continue
        fill = { ...fill, fxRate: rate.fxRate, fxDate: rate.fxDate, fxSource: rate.fxSource }
      }
      try {
        const result = await call('fill', { target: order.id, fill })
        if (result?.order?.status === 'filled') summary.filled++
      } catch (error) {
        // Unknown whether it arrived. The order is looked at again, and a fill that did happen answers as filled.
        log({ event: 'order-fill-failed', code: error?.code ?? 'ERROR' })
      }
    }
    return summary
  }

  return {
    wake() { generation++; notBefore = 0 },
    /** One pass. Never overlaps itself; returns null when there is nothing to do yet or the pass failed. */
    run() {
      if (running) return running
      if (clock() < notBefore) return Promise.resolve(null)
      running = sweep().catch(error => {
        failures++
        notBefore = clock() + Math.min(retryMs * 2 ** (failures - 1), idleMs)
        if (failures === 1 || failures % 20 === 0) log({ event: 'order-sweep-failed', code: error?.code ?? 'ERROR', failures })
        return null
      }).finally(() => { running = undefined })
      return running
    },
    settled: () => running ?? Promise.resolve(),
  }
}

const uuid = { type: 'string', pattern: uuidPattern }
const noQuery = { type: 'object', additionalProperties: false }
const accountParams = { type: 'object', required: ['kind', 'account'], properties: { kind: { enum: ['paper', 'challenge'] }, account: uuid } }

// Request validation would turn true into 1 or "5" into 5; in an order that changes what was asked.
async function numbersOnly(request, reply) {
  const body = request.body
  if (body === null || typeof body !== 'object' || Array.isArray(body) || typeof body.quantity !== 'number' || typeof body.limitPrice !== 'number') return reply.code(400).send({ code: 'INVALID_ORDER' })
}

export function registerOrders(app, { membership, rateHistory, toss, calendar = createKrxCalendar(), clock = Date.now, everyMs = 0,
  fillsEnabled = process.env.CHALLENGE_TOSS_FILLS === '1', log = () => {} }) {
  const call = (operation, args) => membership.orders(operation, args)
  const quotesReady = () => Boolean(toss?.enabled && toss.configured && typeof toss.quotes === 'function')
  // Fills run on the Toss market data, which is licensed for the owner's personal use: the same gate as challenge market orders.
  const mayTrade = memberId => fillsEnabled || Boolean(membership.isAdmin?.(memberId))
  const engine = createOrderEngine({ membership, toss, rateHistory, mayTrade, calendar, clock, log })

  function sessionsAt(now) {
    return Object.fromEntries(['KR', 'US'].map(market => {
      const found = dayOrderWindow(market, now, calendar)
      const day = market === 'US' ? newYorkDay(now) : seoulDay(now)
      return [market, { phase: found?.window.phase ?? null, known: market === 'US' ? usKnown(day) : calendar.known(day),
        closesAt: found ? iso(found.window.close) : null, expiresAt: found ? iso(found.expiresAt) : null,
        nextOpen: found ? null : iso(nextTradingOpen(market, now, calendar)) }]
    }))
  }

  app.get('/api/v1/orders/:kind/:account', { schema: { querystring: noQuery, params: accountParams } }, async (request, reply) => {
    const result = await call('list', { member_id: request.memberUser.id, kind: request.params.kind, target: request.params.account })
    if (typeof result?.error === 'string') return answered(reply, result)
    if (!Array.isArray(result?.orders) || typeof result.reservedKrw !== 'number') throw unavailable()
    const allowed = mayTrade(request.memberUser.id)
    return { orders: result.orders, reservedKrw: result.reservedKrw, serverTime: iso(clock()), sessions: sessionsAt(clock()),
      trading: { allowed: allowed && quotesReady(), reason: !allowed ? 'not-permitted' : quotesReady() ? null : 'unavailable' } }
  })

  app.post('/api/v1/orders/:kind/:account', {
    preValidation: numbersOnly,
    schema: { querystring: noQuery, params: accountParams, body: {
      type: 'object', additionalProperties: false, required: ['requestId', 'market', 'symbol', 'side', 'quantity', 'limitPrice'],
      properties: {
        requestId: uuid, market: { enum: ['KR', 'US'] }, exchange: { type: 'string', pattern: '^[A-Z0-9_-]{1,24}$' },
        symbol: { type: 'string', pattern: '^[A-Z0-9][A-Z0-9._-]{0,31}$' }, name: { type: 'string', maxLength: 120 }, side: { enum: ['buy', 'sell'] },
        quantity: { type: 'number', minimum: 1, maximum: 1_000_000_000 }, limitPrice: { type: 'number', exclusiveMinimum: 0, maximum: 1_000_000_000 },
        memo: { type: 'string', maxLength: 120 },
      } } },
  }, async (request, reply) => {
    const { market, symbol, quantity, limitPrice } = request.body
    const scale = market === 'KR' ? 1 : 10_000
    if (!symbolPattern[market].test(symbol) || !Number.isInteger(quantity) || Math.abs(Math.round(limitPrice * scale) / scale - limitPrice) > 1e-12) return refuse(reply, 'INVALID_ORDER')
    if (!mayTrade(request.memberUser.id)) return refuse(reply, 'QUOTES_NOT_PERMITTED')
    const closed = () => refuse(reply, (market === 'US' ? usKnown(newYorkDay(clock())) : calendar.known(seoulDay(clock()))) ? 'MARKET_CLOSED' : 'CALENDAR_UNAVAILABLE')
    if (!dayOrderWindow(market, clock(), calendar)) return closed()
    if (!quotesReady()) return refuse(reply, 'QUOTE_UNAVAILABLE')
    // The price is not used here. The lookup proves the engine will be able to watch this symbol, in this currency.
    let rows
    try { rows = await toss.quotes([symbol]) } catch { return refuse(reply, 'QUOTE_UNAVAILABLE') }
    if (!rows?.some(row => row.symbol?.toUpperCase() === symbol && row.currency === currencyOf(market))) return refuse(reply, 'QUOTE_UNAVAILABLE')
    let rate = null
    if (market === 'US') {
      rate = rateForDate(await Promise.resolve().then(rateHistory).catch(() => null), seoulDay(clock()))
      if (!rate) return refuse(reply, 'FX_UNAVAILABLE')
    }
    // Judged after the lookups: they took time, and the window may have closed meanwhile.
    const found = dayOrderWindow(market, clock(), calendar)
    if (!found) return closed()
    const result = await call('place', {
      member_id: request.memberUser.id, kind: request.params.kind, target: request.params.account, request: request.body.requestId,
      spec: { market, exchange: request.body.exchange ?? defaultExchange[market], symbol, name: request.body.name, side: request.body.side, quantity, limitPrice,
        memo: request.body.memo, expiresAt: iso(found.expiresAt), windowOpen: iso(found.window.open), windowClose: iso(found.window.close), ...rate },
    })
    if (result?.order) engine.wake()
    return answered(reply, result)
  })

  // Cancelling only releases a reservation, so it needs neither a session nor quote permission.
  app.delete('/api/v1/orders/:order', {
    schema: { querystring: noQuery, params: { type: 'object', required: ['order'], properties: { order: uuid } } },
  }, async (request, reply) => answered(reply, await call('cancel', { member_id: request.memberUser.id, target: request.params.order })))

  app.decorate('orderEngine', engine)
  if (everyMs > 0) {
    let timer
    app.addHook('onReady', async () => {
      // The first pass picks up whatever was open before a restart.
      timer = setInterval(() => { void engine.run() }, everyMs)
      timer.unref()
    })
    app.addHook('preClose', async () => { clearInterval(timer); await engine.settled() })
  }
}
