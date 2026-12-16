// Member portfolio routes. The member id is always the verified requester's; currency, exchange rate and every balance
// check are decided here or in the database, never taken from the request.
import { ProviderError } from './public-provider.mjs'
import { uuidPattern } from './membership-provider.mjs'

export const topupAmounts = [100_000, 300_000, 500_000, 1_000_000, 5_000_000, 10_000_000]
const unavailable = () => new ProviderError(503, 'PORTFOLIO_UNAVAILABLE')
const maxRateGapDays = 10

const refusalStatus = {
  ACCOUNT_NOT_FOUND: 404, TRADE_NOT_FOUND: 404,
  REVISION_CONFLICT: 409, ACCOUNT_CLOSED: 409, REQUEST_REUSED: 409, OVERSELL: 409, INSUFFICIENT_CASH: 409,
  TRADE_LIMIT: 409, PRINCIPAL_LIMIT: 409, ORDER_FILLED_TRADE: 409,
  INVALID_TRADE: 400, INVALID_AMOUNT: 400, FUTURE_DATE: 400, PAPER_ONLY: 400,
  FX_UNAVAILABLE: 503,
}

function accountState(value, kind) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || (kind && value.kind !== kind)
    || !Number.isSafeInteger(value.revision) || !Array.isArray(value.transactions) || !Array.isArray(value.cash)) throw unavailable()
  return value
}

// A write answers with the changed account, or with the reason it was refused (nothing was stored then).
function written(reply, result) {
  if (typeof result?.error === 'string') {
    if (!Object.hasOwn(refusalStatus, result.error)) throw unavailable()
    return reply.code(refusalStatus[result.error]).send({ code: result.error,
      ...(typeof result.date === 'string' && { date: result.date }), ...(typeof result.symbol === 'string' && { symbol: result.symbol }) })
  }
  return { account: accountState(result?.account) }
}

/** The last USD/KRW publication on or before the trade date (at most 10 days earlier); null when there is none. */
export function rateForDate(history, date) {
  let found
  for (const point of history?.points ?? []) {
    if (point.observationDate <= date && point.rate > 0 && (!found || point.observationDate > found.observationDate)) found = point
  }
  if (!found || !(Date.parse(date) - Date.parse(found.observationDate) <= maxRateGapDays * 86_400_000)) return null
  const source = [history.source?.name, history.source?.agency].filter(Boolean).join(' · ').slice(0, 60)
  return { fxRate: Math.round(found.rate * 1e8) / 1e8, fxDate: found.observationDate, fxSource: source || 'reference rate' }
}

const uuid = { type: 'string', pattern: uuidPattern }
const noQuery = { type: 'object', additionalProperties: false }
const revision = { type: 'integer', minimum: 1, maximum: 2147483647 }
const amount = { type: 'number', minimum: 0, maximum: 1_000_000_000 }
const tradeSchema = {
  type: 'object', additionalProperties: false, required: ['market', 'exchange', 'symbol', 'side', 'date', 'quantity', 'price'],
  properties: {
    market: { enum: ['KR', 'US'] },
    exchange: { type: 'string', pattern: '^[A-Z0-9_-]{1,24}$' },
    symbol: { type: 'string', pattern: '^[A-Z0-9._-]{1,32}$' },
    name: { type: 'string', maxLength: 120 },
    side: { enum: ['buy', 'sell'] },
    date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    quantity: { type: 'number', exclusiveMinimum: 0, maximum: 1_000_000_000 },
    price: amount, fee: amount, tax: amount,
    memo: { type: 'string', maxLength: 120 },
    tags: { type: 'array', maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 20 } },
  },
}
const params = (...names) => ({ type: 'object', required: names, properties: Object.fromEntries(names.map(name => [name, uuid])) })
const body = (required, properties) => ({ type: 'object', additionalProperties: false, required, properties })

// Request validation would turn true into 1, "1" into 1 and null into 0. In a ledger that changes what was entered.
async function numbersOnly(request, reply) {
  const trade = request.body?.trade
  // An array of one is also turned into its element, so both levels must already be plain objects.
  const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  if (!plain(request.body) || (trade !== undefined && !plain(trade))) return reply.code(400).send({ code: 'INVALID_TRADE' })
  const values = [request.body?.revision, ...['quantity', 'price', 'fee', 'tax'].map(key => trade?.[key])]
  if (values.some(value => value !== undefined && typeof value !== 'number')) return reply.code(400).send({ code: 'INVALID_TRADE' })
}

export function registerPortfolio(app, { membership, rateHistory }) {
  const call = (operation, args) => membership.portfolio(operation, args)

  async function prepared(trade) {
    const rate = trade.market === 'US' ? rateForDate(await rateHistory().catch(() => null), trade.date) : null
    return { ...trade, currency: trade.market === 'US' ? 'USD' : 'KRW', ...rate }
  }

  app.get('/api/v1/portfolio', { schema: { querystring: noQuery } }, async request => {
    const result = await call('read', { member_id: request.memberUser.id })
    return { real: accountState(result?.real, 'real'), paper: accountState(result?.paper, 'paper') }
  })

  app.post('/api/v1/portfolio/:account/transactions', {
    preValidation: numbersOnly, schema: { querystring: noQuery, params: params('account'), body: body(['requestId', 'trade'], { requestId: uuid, trade: tradeSchema }) },
  }, async (request, reply) => written(reply, await call('trade', {
    member_id: request.memberUser.id, account: request.params.account, action: 'create', target: null, expected: null,
    request: request.body.requestId, trade: await prepared(request.body.trade),
  })))

  app.patch('/api/v1/portfolio/:account/transactions/:transaction', {
    preValidation: numbersOnly, schema: { querystring: noQuery, params: params('account', 'transaction'), body: body(['revision', 'trade'], { revision, trade: tradeSchema }) },
  }, async (request, reply) => written(reply, await call('trade', {
    member_id: request.memberUser.id, account: request.params.account, action: 'update', target: request.params.transaction,
    expected: request.body.revision, request: null, trade: await prepared(request.body.trade),
  })))

  app.delete('/api/v1/portfolio/:account/transactions/:transaction', {
    schema: { querystring: body(['revision'], { revision }), params: params('account', 'transaction') },
  }, async (request, reply) => written(reply, await call('trade', {
    member_id: request.memberUser.id, account: request.params.account, action: 'delete', target: request.params.transaction,
    expected: request.query.revision, request: null, trade: null,
  })))

  app.post('/api/v1/portfolio/:account/topups', {
    schema: { querystring: noQuery, params: params('account'),
      body: body(['requestId', 'amount'], { requestId: uuid, amount: { enum: topupAmounts } }) },
  }, async (request, reply) => written(reply, await call('topup', {
    member_id: request.memberUser.id, account: request.params.account, request: request.body.requestId, amount: request.body.amount,
  })))

  app.post('/api/v1/portfolio/:account/reset', {
    preValidation: numbersOnly, schema: { querystring: noQuery, params: params('account'), body: body(['revision'], { revision }) },
  }, async (request, reply) => written(reply, await call('reset', {
    member_id: request.memberUser.id, account: request.params.account, expected: request.body.revision,
  })))
}
