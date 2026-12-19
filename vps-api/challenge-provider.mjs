// Investment challenge routes and the settlement sweep. The member id is always the verified requester's. Time, session,
// price and exchange rate are decided here (and re-checked in the database); nothing of them comes from the request.
// Virtual money only: no real order is ever sent, and the market-data provider is read-only.
import { ProviderError } from './public-provider.mjs'
import { uuidPattern } from './membership-provider.mjs'
import { createKrxCalendar } from './krx-calendar-provider.mjs'
import { rateForDate } from './portfolio-provider.mjs'
import {
  challengeAmounts, challengePeriod, challengeWeeks, challengeMarkets, krRegular, lastSessionDay, marketsOf, newYorkDay, remainingTradingDays,
  nextTradingOpen, seoulDay, tradingWindow, usKnown, usRegular,
} from './challenge-schedule-provider.mjs'

const unavailable = () => new ProviderError(503, 'CHALLENGE_UNAVAILABLE')
const refusalStatus = {
  CHALLENGE_NOT_FOUND: 404,
  REVISION_CONFLICT: 409, ALREADY_RUNNING: 409, REQUEST_REUSED: 409, CHALLENGE_ENDED: 409, CHALLENGE_ABANDONED: 409, MARKET_NOT_ALLOWED: 409,
  INSUFFICIENT_CASH: 409, OVERSELL: 409, TRADE_LIMIT: 409, PERIOD_UNAVAILABLE: 409, NOT_ENDED: 409,
  CALENDAR_UNAVAILABLE: 409, MARKET_CLOSED: 409, QUOTES_NOT_PERMITTED: 403,
  INVALID_CHALLENGE: 400, INVALID_TRADE: 400,
  STALE_QUOTE: 503, QUOTE_UNAVAILABLE: 503, FX_UNAVAILABLE: 503, VALUATION_INCOMPLETE: 503,
}

// How old a fill price may be. A last-trade timestamp inside this window means the stock traded just now; a thinly traded
// one that has not is refused rather than filled at an old price. Bounded so a setting can neither disable the check nor stall it.
export const quoteMaxAgeMs = (env = process.env) => Math.min(Math.max(Number(env.CHALLENGE_QUOTE_MAX_AGE_SEC) || 120, 10), 120) * 1000
const symbolPattern = { KR: /^[0-9A-Z]{6}$/, US: /^[A-Z][A-Z0-9.-]{0,9}$/ }
// The closing bar is trusted only this long after the close.
const settleDelayMs = 10 * 60_000
const defaultExchange = { KR: 'XKRX', US: 'XNAS' }

function challengeState(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !Number.isSafeInteger(value.revision) || !Array.isArray(value.trades)) throw unavailable()
  return value
}
function written(reply, result) {
  if (typeof result?.error === 'string') {
    if (!Object.hasOwn(refusalStatus, result.error)) throw unavailable()
    return reply.code(refusalStatus[result.error]).send({ code: result.error, ...(typeof result.symbol === 'string' && { symbol: result.symbol }) })
  }
  return { challenge: challengeState(result?.challenge) }
}
const refuse = (reply, code, extra) => reply.code(refusalStatus[code]).send({ code, ...extra })

const uuid = { type: 'string', pattern: uuidPattern }
const noQuery = { type: 'object', additionalProperties: false }
const params = (...names) => ({ type: 'object', required: names, properties: Object.fromEntries(names.map(name => [name, uuid])) })
const body = (required, properties) => ({ type: 'object', additionalProperties: false, required, properties })
const revision = { type: 'integer', minimum: 1, maximum: 2147483647 }
// Validation would turn true into 1 or "5" into 5; in a ledger that changes what was asked.
async function numbersOnly(request, reply) {
  const plain = request.body !== null && typeof request.body === 'object' && !Array.isArray(request.body)
  const values = plain ? [request.body.quantity, request.body.revision, request.body.weeks, request.body.amount] : [0]
  if (!plain || values.some(value => value !== undefined && typeof value !== 'number')) return reply.code(400).send({ code: 'INVALID_TRADE' })
}

/**
 * @param {object} deps membership (finance RPC), rateHistory (USD/KRW history), toss (read-only quotes and candles),
 *   calendar (KRX), clock, settleEveryMs (0 = no background sweep), log
 */
export function registerChallenge(app, { membership, rateHistory, toss, calendar = createKrxCalendar(), clock = Date.now, settleEveryMs = 0, fillsEnabled = process.env.CHALLENGE_TOSS_FILLS === '1', quoteMaxAge = quoteMaxAgeMs(), log = () => {} }) {
  const call = (operation, args) => membership.challenge(operation, args)
  const quotesReady = () => Boolean(toss?.enabled && toss.configured && typeof toss.quotes === 'function')
  // The Toss market data is licensed for the owner's personal use. Until that is confirmed to cover filling other members'
  // orders (CHALLENGE_TOSS_FILLS=1), only the owner's challenge trades on it; everyone else can join and see the account.
  const mayTrade = memberId => fillsEnabled || Boolean(membership.isAdmin?.(memberId))

  /** What a join would look like right now: end, remaining trading days per market, and whether the calendar covers it. */
  function offers(now) {
    return challengeWeeks.map(weeks => {
      const period = challengePeriod(now, weeks)
      if (!period) return { weeks, available: false, markets: Object.fromEntries(challengeMarkets.map(market => [market, false])) }
      const remaining = Object.fromEntries(['KR', 'US'].map(market => [market, remainingTradingDays(market, now, period.endsAt, calendar)]))
      const covered = Object.fromEntries(challengeMarkets.map(choice => [choice, marketsOf(choice).every(market => remaining[market].known)]))
      return { weeks, available: true, startsAt: new Date(now).toISOString(), endsAt: new Date(period.endsAt).toISOString(), firstWeek: period.firstWeek,
        remainingDays: { KR: remaining.KR.days, US: remaining.US.days }, markets: covered }
    })
  }

  /**
   * A fill price the server can stand behind, or a refusal code. `endsAt` caps every window at the challenge end.
   * The quote must be a trade seen inside the CURRENT window (pre-market, regular or after-market): a print from before the
   * window opened (the regular close in the after-market, yesterday's trade, a venue that was not trading) is never used.
   */
  async function fillQuote(market, symbol, start, endsAt) {
    const closedAnswer = at => {
      const day = market === 'US' ? newYorkDay(at) : seoulDay(at)
      const known = market === 'US' ? remainingTradingDays('US', at, at + 1, calendar).known : calendar.known(day)
      return { error: known ? 'MARKET_CLOSED' : 'CALENDAR_UNAVAILABLE' }
    }
    const window = tradingWindow(market, start, calendar, endsAt)
    if (!window) return closedAnswer(start)
    if (!quotesReady()) return { error: 'QUOTE_UNAVAILABLE' }
    let rows
    try { rows = await toss.quotes([symbol]) } catch { return { error: 'QUOTE_UNAVAILABLE' } }
    const row = rows?.find(item => item.symbol?.toUpperCase() === symbol)
    const observed = Date.parse(row?.observedAt ?? '')
    const currency = market === 'US' ? 'USD' : 'KRW'
    if (!row || !(row.price > 0) || !Number.isFinite(row.price) || row.currency !== currency || !Number.isFinite(observed)) return { error: 'QUOTE_UNAVAILABLE' }
    // Judged at the moment the answer is in hand, not when the request arrived: the session may have closed, or changed
    // (regular -> after-market) while the quote was fetched. A different window is a different session: start over.
    const now = clock()
    const current = tradingWindow(market, now, calendar, endsAt)
    if (!current || current.open !== window.open) return closedAnswer(now)
    // Not from before this window opened (strictly after it for the extended sessions, so the regular closing print
    // cannot become an after-market fill), not older than the window, not from the future.
    const beforeOpen = window.phase === 'regular' ? observed < window.open : observed <= window.open || observed < (window.fillFrom ?? 0)
    if (beforeOpen || now - observed > quoteMaxAge || observed - now > 5000) return { error: 'STALE_QUOTE' }
    return { price: row.price, observedAt: new Date(observed).toISOString(), source: 'Toss Securities Open API (last trade)', window }
  }

  /** USD/KRW reference rate for a day, with its source; null when there is none close enough. */
  async function dollarRate(day) {
    const rate = rateForDate(await rateHistory().catch(() => null), day)
    return rate ? { fxRate: rate.fxRate, fxDate: rate.fxDate, fxSource: rate.fxSource } : null
  }

  /** Where each market stands for this challenge right now: its tradable window (if any) and the next opening the calendar can show. */
  function sessionsAt(now, endsAt) {
    const iso = value => value === null ? null : new Date(value).toISOString()
    return Object.fromEntries(['KR', 'US'].map(market => {
      const window = tradingWindow(market, now, calendar, endsAt)
      const known = remainingTradingDays(market, now, now + 1, calendar).known
      return [market, { phase: window?.phase ?? null, known, closesAt: window ? iso(window.close) : null,
        nextOpen: window ? null : iso(nextTradingOpen(market, now, calendar, endsAt)) }]
    }))
  }

  app.get('/api/v1/challenge', { schema: { querystring: noQuery } }, async request => {
    const now = clock()
    const result = await call('read', { member_id: request.memberUser.id })
    const endsAt = result?.current ? Date.parse(result.current.endsAt) : Infinity
    return {
      sessions: sessionsAt(now, Number.isNaN(endsAt) ? 0 : endsAt),
      serverTime: new Date(now).toISOString(), amounts: challengeAmounts, defaultAmount: 1_000_000, defaultWeeks: 2, offers: offers(now),
      trading: { quotes: quotesReady() && mayTrade(request.memberUser.id), reason: !mayTrade(request.memberUser.id) ? 'not-permitted' : quotesReady() ? null : 'unavailable' },
      current: result?.current ? challengeState(result.current) : null,
      // Trading days left in each market until the end; null where no published calendar covers the span.
      remaining: result?.current ? Object.fromEntries(['KR', 'US'].map(market =>
        [market, remainingTradingDays(market, now, Date.parse(result.current.endsAt), calendar).days])) : null,
      // Given up with nothing executed is a cancelled entry: kept in the database, not listed as a past challenge.
      history: Array.isArray(result?.history) ? result.history.map(item => ({ ...challengeState(item) })).filter(item => !(item.status === 'abandoned' && item.tradeCount === 0))
        : (() => { throw unavailable() })(),
    }
  })

  app.get('/api/v1/challenge/:challenge', { schema: { querystring: noQuery, params: params('challenge') } }, async (request, reply) => {
    const result = await call('detail', { member_id: request.memberUser.id, target: request.params.challenge })
    if (!result) return refuse(reply, 'CHALLENGE_NOT_FOUND')
    return { challenge: challengeState(result) }
  })

  app.post('/api/v1/challenge', {
    preValidation: numbersOnly,
    schema: { querystring: noQuery, body: body(['requestId', 'weeks', 'markets', 'amount'], {
      requestId: uuid, weeks: { enum: challengeWeeks }, markets: { enum: challengeMarkets }, amount: { enum: challengeAmounts } }) },
  }, async (request, reply) => {
    const now = clock()
    const { weeks, markets, amount, requestId } = request.body
    const period = challengePeriod(now, weeks)
    // A challenge whose end or trading days cannot be placed from a published calendar is not started.
    if (!period || !marketsOf(markets).every(market => remainingTradingDays(market, now, period.endsAt, calendar).known)) {
      return refuse(reply, 'CALENDAR_UNAVAILABLE')
    }
    return written(reply, await call('join', {
      member_id: request.memberUser.id, request: requestId, weeks, markets, amount, first_week: period.firstWeek, ends: new Date(period.endsAt).toISOString(),
    }))
  })

  app.post('/api/v1/challenge/:challenge/trades', {
    preValidation: numbersOnly,
    schema: { querystring: noQuery, params: params('challenge'), body: body(['requestId', 'market', 'symbol', 'side', 'quantity'], {
      requestId: uuid, market: { enum: ['KR', 'US'] }, exchange: { type: 'string', pattern: '^[A-Z0-9_-]{1,24}$' },
      symbol: { type: 'string', pattern: '^[A-Z0-9][A-Z0-9._-]{0,31}$' }, name: { type: 'string', maxLength: 120 }, side: { enum: ['buy', 'sell'] },
      quantity: { type: 'number', exclusiveMinimum: 0, maximum: 1_000_000_000 }, memo: { type: 'string', maxLength: 120 } }) },
  }, async (request, reply) => {
    const { market, symbol, quantity } = request.body
    // Whole shares only, in both markets.
    if (!symbolPattern[market].test(symbol) || !Number.isInteger(quantity)) return refuse(reply, 'INVALID_TRADE')
    if (!mayTrade(request.memberUser.id)) return refuse(reply, 'QUOTES_NOT_PERMITTED')
    // The end is read from the stored challenge; nothing of it comes from the request. A challenge that is not running refuses here.
    const stored = await call('detail', { member_id: request.memberUser.id, target: request.params.challenge })
    if (!stored) return refuse(reply, 'CHALLENGE_NOT_FOUND')
    const endsAt = Date.parse(challengeState(stored).endsAt)
    if (!Number.isFinite(endsAt)) throw unavailable()
    if (stored.status === 'abandoned') return refuse(reply, 'CHALLENGE_ABANDONED')
    if (stored.status !== 'active') return refuse(reply, 'CHALLENGE_ENDED')
    const now = clock()
    if (now >= endsAt) return refuse(reply, 'CHALLENGE_ENDED')
    const quote = await fillQuote(market, symbol, now, endsAt)
    if (quote.error) return refuse(reply, quote.error)
    const rate = market === 'US' ? await dollarRate(seoulDay(now)) : null
    if (market === 'US' && !rate) return refuse(reply, 'FX_UNAVAILABLE')
    // The rate lookup took time too: the same window must still be open, and the challenge must not have ended.
    const last = tradingWindow(market, clock(), calendar, endsAt)
    if (!last || last.open !== quote.window.open) return refuse(reply, 'MARKET_CLOSED')
    return written(reply, await call('trade', {
      member_id: request.memberUser.id, target: request.params.challenge, request: request.body.requestId,
      fill: { market, exchange: request.body.exchange ?? defaultExchange[market], symbol, name: request.body.name, side: request.body.side, quantity,
        // The window the server judged; the database checks it again against its own clock under the row lock.
        windowOpen: new Date(quote.window.open).toISOString(), windowClose: new Date(quote.window.close).toISOString(),
        priceNotBefore: new Date(quote.window.phase === 'regular' ? quote.window.open : Math.max(quote.window.open + 1, quote.window.fillFrom ?? 0)).toISOString(),
        price: quote.price, currency: market === 'US' ? 'USD' : 'KRW', priceObservedAt: quote.observedAt, priceSource: quote.source, memo: request.body.memo, ...rate },
    }))
  })

  app.post('/api/v1/challenge/:challenge/abandon', {
    preValidation: numbersOnly,
    schema: { querystring: noQuery, params: params('challenge'), body: body(['revision', 'confirm'], { revision, confirm: { enum: [true] } }) },
  }, async (request, reply) => {
    const answer = await call('abandon', { member_id: request.memberUser.id, target: request.params.challenge, expected: request.body.revision })
    if (typeof answer?.error === 'string' || !answer?.challenge) return written(reply, answer)
    // Trading is already stopped. A challenge without positions is settled at once; one with positions waits for the close.
    await settleOne(answer.challenge.id).catch(() => {})
    const latest = await call('detail', { member_id: request.memberUser.id, target: request.params.challenge }).catch(() => null)
    return { challenge: challengeState(latest ?? answer.challenge) }
  })

  // ---- Settlement ----
  /**
   * Price used to value a position, or null (the challenge then simply waits). A challenge that ran to its end is valued at the
   * market's last regular close on or before the end; an abandoned one at the close of the day it was abandoned (once closed),
   * or of the last session before it. Never a provisional bar, and NEVER a close that came before the position's latest buy:
   * pre-market and after-market fills can be bought after the close a plain end-of-day rule would pick, and that older close would
   * book a profit or loss that no market move produced. For such a position:
   *  - abandoned: the first regular close after the buy (the same "close of the abandonment day" idea; waits until it exists);
   *  - ran to its end (a final-day Korean after-market buy): the last 1-minute bar that ended after the buy and before the end,
   *    never anything after the end; waits when there is none.
   */
  async function priceOf(position, valueAt, abandoned) {
    const market = position.market
    const zoneDay = market === 'US' ? newYorkDay : seoulDay
    const session = market === 'US' ? usRegular : day => krRegular(day, calendar)
    const knownDay = market === 'US' ? usKnown : calendar.known
    if (!toss?.enabled || !toss.configured) return null
    // Without the time of the latest buy nothing proves the close came after it: wait.
    const acquired = Date.parse(position.lastBuyAt ?? '')
    if (!Number.isFinite(acquired) || acquired > valueAt) return null
    const sameDay = abandoned ? session(zoneDay(valueAt)) : null
    const inSession = sameDay && valueAt >= sameDay.open && valueAt < sameDay.close
    let day = inSession ? sameDay.day : lastSessionDay(market, valueAt, calendar)
    let closes = day ? session(day)?.close : undefined
    if (day && closes && closes < acquired) {
      day = undefined
      if (abandoned) {
        for (let next = zoneDay(acquired), guard = 0; guard < 10; next = new Date(Date.parse(next + 'T12:00:00Z') + 86_400_000).toISOString().slice(0, 10), guard++) {
          if (!knownDay(next)) return null
          const regular = session(next)
          if (regular && regular.close > acquired) { day = next; closes = regular.close; break }
        }
      } else {
        return lastBarPrice(position, acquired, valueAt, zoneDay)
      }
    }
    if (!day || !closes || clock() < closes + settleDelayMs || typeof toss.candles !== 'function') return null
    // Enough daily bars to reach back to that day, however long the sweep was away.
    const count = Math.min(1000, Math.ceil((clock() - Date.parse(day)) / 86_400_000) + 10)
    const result = await toss.candles(position.symbol, { interval: '1d', adjusted: false, count })
    const bar = result?.bars?.find(item => item.tradingDate === day)
    const price = bar?.close
    if (!bar || !(price > 0) || (bar.currency && bar.currency !== position.currency)) return null
    return { ...position, price, currency: position.currency, tradingDate: day, source: 'Toss Securities Open API (1d close)', basis: 'close' }
  }

  /** Last 1-minute bar that closed after the position's latest buy and not after `valueAt`; null when the provider has none. */
  async function lastBarPrice(position, acquired, valueAt, zoneDay) {
    if (clock() < valueAt + settleDelayMs || typeof toss.candles !== 'function') return null
    // Normally the newest bars reach back past the buy. After a long outage they do not: ask for the bars before the end instead
    // (the span from the buy to the end is at most one day, well inside the 1000-bar limit), so the wait never becomes permanent.
    const sinceBuy = Math.ceil((clock() - acquired) / 60_000) + 5
    const late = sinceBuy > 1000
    const count = late ? Math.min(1000, Math.ceil((valueAt - acquired) / 60_000) + 5) : sinceBuy
    const result = await toss.candles(position.symbol, { interval: '1m', adjusted: false, count, ...(late && { before: new Date(valueAt + 60_000).toISOString() }) })
    const bar = (result?.bars ?? []).filter(item => {
      const end = Date.parse(item.time) + 60_000
      return end <= valueAt && end > acquired && item.close > 0 && (!item.currency || item.currency === position.currency)
    }).at(-1)
    if (!bar) return null
    const ends = Date.parse(bar.time) + 60_000
    return { ...position, price: bar.close, currency: position.currency, tradingDate: zoneDay(Date.parse(bar.time)), source: 'Toss Securities Open API (1m last bar)',
      basis: 'last-bar', observedAt: new Date(ends).toISOString() }
  }

  async function valuationFor(item) {
    const valueAt = Date.parse(item.valueAt)
    const prices = []
    for (const position of item.positions) {
      const priced = await priceOf(position, valueAt, item.status === 'abandoned')
      if (!priced) return null
      prices.push({ market: priced.market, exchange: priced.exchange, symbol: priced.symbol, currency: priced.currency, price: priced.price,
        tradingDate: priced.tradingDate, source: priced.source, basis: priced.basis, observedAt: priced.observedAt })
    }
    let fx = null
    if (item.positions.some(position => position.currency === 'USD')) {
      const rate = await dollarRate(prices.find(price => price.currency === 'USD').tradingDate)
      if (!rate) return null
      fx = { rate: rate.fxRate, date: rate.fxDate, source: rate.fxSource }
    }
    return { prices, ...(fx && { fx }) }
  }

  async function settleItem(item) {
    const valuation = await valuationFor(item)
    if (!valuation) return false
    const result = await call('settle', { target: item.id, valuation })
    return !result?.error
  }
  async function settleOne(id) {
    const due = await call('due', {})
    const item = due?.find(entry => entry.id === id)
    return item ? settleItem(item) : false
  }

  let running
  /** Settles every ended or abandoned challenge that is waiting for its final valuation. Safe to run twice at once. */
  async function sweep() {
    if (running) return running
    running = (async () => {
      const due = await call('due', {})
      if (!Array.isArray(due)) throw unavailable()
      let settled = 0
      for (const item of due) {
        try { if (await settleItem(item)) settled++ } catch (error) { log({ event: 'challenge-settle-failed', code: error?.code ?? 'ERROR' }) }
      }
      return { due: due.length, settled }
    })().finally(() => { running = undefined })
    return running
  }
  app.decorate('challengeSweep', sweep)

  if (settleEveryMs > 0) {
    let timer
    app.addHook('onReady', async () => {
      timer = setInterval(() => { sweep().catch(() => log({ event: 'challenge-sweep-failed' })) }, settleEveryMs)
      timer.unref()
    })
    app.addHook('preClose', async () => { clearInterval(timer); await running?.catch(() => {}) })
  }
}
