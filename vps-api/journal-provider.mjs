// Member investment journal routes. The member id is always the verified requester's; ownership of a linked trade is
// checked in the database, and the stock of a linked entry is taken from the trade, never from the request.
import { ProviderError } from './public-provider.mjs'
import { uuidPattern } from './membership-provider.mjs'

const unavailable = () => new ProviderError(503, 'JOURNAL_UNAVAILABLE')
const refusalStatus = {
  ENTRY_NOT_FOUND: 404, TRADE_NOT_FOUND: 404,
  REVISION_CONFLICT: 409, REQUEST_REUSED: 409, REQUEST_CHANGED: 409, JOURNAL_LIMIT: 409,
  INVALID_ENTRY: 400, EMPTY_ENTRY: 400, FUTURE_DATE: 400,
}
const uuid = { type: 'string', pattern: uuidPattern }
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }
const text = max => ({ type: ['string', 'null'], maxLength: max })
const revision = { type: 'integer', minimum: 1, maximum: 2147483647 }
const entrySchema = {
  type: 'object', additionalProperties: false, required: ['accountKind'],
  properties: {
    accountKind: { enum: ['real', 'paper', 'challenge'] }, basisDate: date, title: text(120), tradeId: { type: ['string', 'null'], pattern: uuidPattern },
    market: { enum: ['KR', 'US', null] }, exchange: { type: ['string', 'null'], pattern: '^[A-Z0-9_-]{1,24}$' },
    symbol: { type: ['string', 'null'], pattern: '^[A-Z0-9._-]{1,32}$' }, stockName: text(120),
    reason: text(2000), strategy: text(2000), plan: text(2000), review: text(2000), signalBasis: text(2000), note: text(2000),
    tags: { type: 'array', maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 20 } },
  },
}
const listQuery = {
  type: 'object', additionalProperties: false,
  properties: { accountKind: { enum: ['real', 'paper', 'challenge'] }, symbol: { type: 'string', pattern: '^[A-Z0-9._-]{1,32}$' }, tradeId: uuid,
    from: date, to: date, tag: { type: 'string', minLength: 1, maxLength: 20 }, q: { type: 'string', maxLength: 100 },
    limit: { type: 'integer', minimum: 1, maximum: 100 }, offset: { type: 'integer', minimum: 0, maximum: 2000 } },
}

function entryOf(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !Number.isSafeInteger(value.revision)) throw unavailable()
  return value
}

function written(reply, result) {
  if (typeof result?.error === 'string') {
    if (!Object.hasOwn(refusalStatus, result.error)) throw unavailable()
    return reply.code(refusalStatus[result.error]).send({ code: result.error })
  }
  return result
}

// Validation would turn "1" into 1 or a number into its text; a journal text is kept exactly as a string or not at all.
async function plainStrings(request, reply) {
  const entry = request.body?.entry
  if (entry === undefined) return
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return reply.code(400).send({ code: 'INVALID_ENTRY' })
  for (const key of ['title', 'stockName', 'reason', 'strategy', 'plan', 'review', 'signalBasis', 'note', 'basisDate', 'tradeId']) {
    if (entry[key] !== undefined && entry[key] !== null && typeof entry[key] !== 'string') return reply.code(400).send({ code: 'INVALID_ENTRY' })
  }
}

export function registerJournal(app, { membership }) {
  const call = (operation, args) => membership.journal(operation, args)

  app.get('/api/v1/journal', { schema: { querystring: listQuery } }, async request => {
    const result = await call('list', { member_id: request.memberUser.id, filter: request.query })
    if (!Array.isArray(result?.entries) || !Number.isSafeInteger(result.total)) throw unavailable()
    result.entries.forEach(entryOf)
    return result
  })

  app.post('/api/v1/journal', {
    preValidation: plainStrings,
    schema: { querystring: { type: 'object', additionalProperties: false },
      body: { type: 'object', additionalProperties: false, required: ['requestId', 'entry'], properties: { requestId: uuid, entry: entrySchema } } },
  }, async (request, reply) => {
    const result = written(reply, await call('save', { member_id: request.memberUser.id, action: 'create', target: null, expected: null,
      request: request.body.requestId, entry: request.body.entry }))
    return result.entry ? { entry: entryOf(result.entry) } : result
  })

  app.patch('/api/v1/journal/:entry', {
    preValidation: plainStrings,
    schema: { querystring: { type: 'object', additionalProperties: false }, params: { type: 'object', required: ['entry'], properties: { entry: uuid } },
      body: { type: 'object', additionalProperties: false, required: ['revision', 'entry'], properties: { revision, entry: entrySchema } } },
  }, async (request, reply) => {
    const result = written(reply, await call('save', { member_id: request.memberUser.id, action: 'update', target: request.params.entry,
      expected: request.body.revision, request: null, entry: request.body.entry }))
    return result.entry ? { entry: entryOf(result.entry) } : result
  })

  app.delete('/api/v1/journal/:entry', {
    schema: { querystring: { type: 'object', additionalProperties: false, required: ['revision'], properties: { revision } },
      params: { type: 'object', required: ['entry'], properties: { entry: uuid } } },
  }, async (request, reply) => written(reply, await call('delete', { member_id: request.memberUser.id, target: request.params.entry, expected: request.query.revision })))
}
