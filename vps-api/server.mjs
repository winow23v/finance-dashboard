import { accessSnapshot } from './data-access-provider.mjs'
import { createCompanyProfiles } from './company-profile-provider.mjs'
import { createIndustries } from './industry-provider.mjs'
import { createCompanyComments, companyComments } from './company-comments-provider.mjs'
import { createThemeAnalysis } from './theme-analysis-provider.mjs'
import { join } from 'node:path'
import { buildIssuerCandidates } from './issuer-candidates-provider.mjs'
import { createIssuerMarketReader, loadIssuerCoverage } from './issuer-market-coverage-provider.mjs'
import { createFinancialStorage } from './financial-storage-provider.mjs'
import { createFundamentalsProvider } from './fundamentals-provider.mjs'
import { registerOciMonitorWeb } from './oci-monitor-web-provider.mjs'
import { registerOciMonitorStatus } from './oci-monitor-status-provider.mjs'
import { createProviderHealth } from './health-provider.mjs'
import { pathToFileURL } from 'node:url'
import { STATUS_CODES } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import Fastify, { LogController } from 'fastify'
import rateLimit from '@fastify/rate-limit'
import { configureMemberFred, createFredProvider, FredError } from './fred-provider.mjs'
import { configureCboeVix } from './cboe-vix-provider.mjs'
import { createMarketCache, MarketError } from './market-cache.mjs'

import { createFxProvider, fxCurrencies, fxPeriods } from './fx-provider.mjs'
import { createReferenceQuotes, registerReferenceQuotes } from './reference-quotes-provider.mjs'
import { createEcosProvider } from './ecos-provider.mjs'
import { createEconomicCalendarProvider } from './economic-calendar-provider.mjs'
import { createTreasuryYieldProvider } from './treasury-yield-provider.mjs'
import { configureMemberFredGroups, fredGroups } from './fred-groups-provider.mjs'
import { createDartProvider, dartPeriods } from './dart-provider.mjs'
import { verifyDartFinancialCache } from './dart-financials-provider.mjs'
import { createMembership, memberStatuses, uuidPattern } from './membership-provider.mjs'
import { registerPortfolio } from './portfolio-provider.mjs'
import { registerChallenge } from './challenge-provider.mjs'
import { registerJournal } from './journal-provider.mjs'
import { registerOrders } from './order-provider.mjs'
import { createAutoTrader, registerAutoTrading } from './autotrade-provider.mjs'
import { createValuationJob, registerValuations } from './valuation-provider.mjs'
import { ProviderError, withHealthMetadata } from './public-provider.mjs'
import { createIndexSnapshot, marketIndices } from './market-index-provider.mjs'
import { configureMemberUsMarket, usTickerSchema } from './us-market-provider.mjs'
import { createScreener } from './screener-provider.mjs'
import { createDiscovery } from './discovery-store-provider.mjs'
import { listView, overviewView, signals, stateNames } from './signals-provider.mjs'
import { configureMemberKrx, createKrxProvider, memberKrxCacheDir } from './krx-provider.mjs'
import { createAnalysisProvider } from './analysis-provider.mjs'
import { configureSec } from './edgar-provider.mjs'
import { aggregateMinutes, configureToss } from './toss-provider.mjs'
import { configureTossStream } from './toss-stream-provider.mjs'
import { createTossUsHistory, createUsMaster, searchTypes } from './us-master-provider.mjs'
import { createTossUsDiscovery } from './us-toss-discovery-provider.mjs'
import { createUsOverview } from './us-overview-provider.mjs'
import { configureUsIntraday } from './us-intraday-provider.mjs'
import { configureTrends, trendKeywordPattern, trendPeriods } from './trends-provider.mjs'

const periods = ['1D', '1W', '1M', '3M', '1Y']
const policies = {
  snapshot: { ttlMs: 30_000, staleAfterMs: 24 * 60 * 60_000 },
  history: { ttlMs: 5 * 60_000, staleAfterMs: 24 * 60 * 60_000 },
}
const unavailableSnapshot = createIndexSnapshot()

function isLocalResearchRequest(request) {
  return request.raw.socket.remoteAddress === '127.0.0.1' &&
    /^127\.0\.0\.1(?::\d+)?$/.test(request.headers.host ?? '') &&
    !Object.keys(request.headers).some(name => name === 'forwarded' || name === 'x-real-ip' || name.startsWith('x-forwarded-'))
}

const noQuery = { type: 'object', additionalProperties: false }

const favoriteSchema = {
  type: 'object', additionalProperties: false, required: ['market', 'exchange', 'symbol'],
  properties: { market: { type: 'string' }, exchange: { type: 'string' }, symbol: { type: 'string' } },
  oneOf: [
    { properties: { market: { const: 'KR' }, exchange: { const: 'XKRX' },
      symbol: { type: 'string', pattern: '^[0-9A-Z]{6}$' } } },
    { properties: { market: { const: 'US' }, exchange: { enum: ['US', 'XNAS', 'XNYS', 'ARCX'] },
      symbol: usTickerSchema } },
  ],
}

// Node parser errors may include the raw HTTP packet, including credentials.
function handleClientError(error, socket) {
  if (error.code === 'ECONNRESET' || socket.destroyed) return
  const [status, message] = error.code === 'ERR_HTTP_REQUEST_TIMEOUT' ? [408, 'Client Timeout']
    : error.code === 'HPE_HEADER_OVERFLOW' ? [431, 'Exceeded maximum allowed HTTP header size']
      : [400, 'Client Error']
  const label = STATUS_CODES[status]
  const body = JSON.stringify({ error: label, message, statusCode: status })
  if (socket.writable) {
    socket.end(`HTTP/1.1 ${status} ${label}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n` +
      `Content-Type: application/json\r\nConnection: close\r\n\r\n${body}`)
  } else {
    socket.destroy()
  }
}

const krxClockReasons = new Set([null, 'weekend', 'before-collection', 'not-published'])

export async function buildApp({
  provider,
  usIntraday,
  cboeVix,
  localIndexResearch,
  localKrx,
  memberKrx,
  memberUs,
  sec,
  trends,
  toss,
  tossStream,
  cache = createMarketCache(),
  logger = true,
  ociMonitorStatus,
  ociMonitorWeb,
  getEconomyIndicators,
  privateAccessToken,
  privateOnly = false,
  membership,
  memberFred,
  financialStorageEnabled = false,
  memberRateLimit = 60,
  challengeClock,
  challengeSettleMs = 0,
  challengeFills,
  // Simulated limit orders: how often the fill engine looks. 0 keeps the timer off (tests); the routes exist either way.
  orderEveryMs = 0,
  // Daily account valuation job (FINANCE_DAILY_VALUATION=1). 0 keeps it off; the read route exists either way.
  valuationEveryMs = 0,
  // Paper auto-trading (AUTOTRADE_ENABLED=1, off by default): how often the strategy runner passes. Without the switch no account can
  // be started and nothing runs; the owner-only routes exist either way.
  autoTradeEveryMs = 0,
  autoTradeEnabled = false,
  discoveryFile,
  usMasterFile,
  tossDiscoveryFiles,
  consentRateLimit = 20,
  fx = createFxProvider(),
  // Spot metals, crypto and off-hours reference prices: each group is off until its FINANCE_REFERENCE_* flag is set.
  referenceQuotes = createReferenceQuotes({ log: entry => { if (logger) console.info(JSON.stringify(entry)) } }),
  ecos = createEcosProvider(),
  economicCalendar = createEconomicCalendarProvider(),
  treasuryYields = createTreasuryYieldProvider(),
  memberFredGroups,
  issuerCoverage,
  // Personal mode: every member route answers only the owner (admin) account. Default off; the session route still
  // answers so the browser can show why access is refused.
  ownerOnly = process.env.FINANCE_OWNER_ONLY === '1',
  dart = createDartProvider(),
  providerHealth = createProviderHealth({ configured: {
    krx: Boolean(memberKrx || localKrx), yfinance: Boolean(memberUs), 'kr-intraday': false,
    fred: Boolean(memberFred), sec: Boolean(sec),
  } }),
  // Refresh the on-demand provider rows once at start so a restart does not leave them as "previous record" until a member
  // happens to open the screen. Off by default so tests never reach a provider.
  warmProviders = false,
} = {}) {
  if (memberKrx && (!membership || privateOnly)) {
    throw new Error('Member KRX requires membership authentication')
  }
  if (memberUs && (!membership || privateOnly)) throw new Error('Member US market requires membership authentication')
  const usValuation = memberUs
  if (memberUs) {
    const provider = memberUs
    memberUs = Object.fromEntries(['index', 'indexAnalysis', 'history', 'stock', 'request'].flatMap(method =>
      typeof provider[method] === 'function'
        ? [[method, (...args) => providerHealth.observe('yfinance', () => provider[method](...args), args[0])]] : []))
    // Cache-only batch reads for the screener: no provider health observation, nothing is collected.
    for (const method of ['screenerSeries', 'screenerVersion', 'screenerSymbols']) if (typeof provider[method] === 'function') memberUs[method] = () => provider[method]()
    // Cache-only as well: the real prices a paper auto-trade is booked at.
    if (typeof provider.executionBars === 'function') memberUs.executionBars = symbol => provider.executionBars(symbol)
  }
  if (memberFred) {
    const load = memberFred
    memberFred = () => providerHealth.observe('fred', load)
  }
  if (sec) {
    const provider = sec
    sec = { ...provider, filings: symbol => providerHealth.observe('sec', () => provider.filings(symbol)),
      companyFacts: symbol => providerHealth.observe('sec', () => provider.companyFacts(symbol)),
      ...(provider.industry && { industry: symbol => providerHealth.observe('sec', () => provider.industry(symbol)) }) }
  }
  const memberSnapshot = (memberKrx || memberUs) && createIndexSnapshot(undefined, memberKrx,
    memberUs ? 'Market indices' : 'KRX OPEN API', memberUs)
  const krxFor = request => localKrx && isLocalResearchRequest(request) ? localKrx : memberKrx
  if (getEconomyIndicators && !/^[a-f0-9]{64}$/.test(privateAccessToken ?? '')) {
    throw new Error('Private FRED access token is missing or invalid')
  }
  const privateAuthorization = getEconomyIndicators ? Buffer.from(`Bearer ${privateAccessToken}`) : null
  const app = Fastify({
    logger,
    clientErrorHandler: handleClientError,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 8192,
    ajv: { customOptions: { removeAdditional: false } },
    trustProxy: (address, hop) => hop === 0 && address === '127.0.0.1',
  })

  app.setErrorHandler((error, request, reply) => {
    const status = error.statusCode >= 400 && error.statusCode <= 599 ? error.statusCode : 500
    if (status >= 500) request.log.warn({ statusCode: status, ...(error instanceof ProviderError && { code: error.code }) }, 'Request failed')
    const label = STATUS_CODES[status] ?? 'Request Failed'
    if (Number.isFinite(error.retryAfter) && error.retryAfter > 0) reply.header('retry-after', Math.ceil(error.retryAfter))
    const message = error instanceof MarketError || error instanceof FredError ? error.message : label
    reply.code(status).send({ statusCode: status, error: label, message,
      ...((error instanceof ProviderError || error instanceof FredError) && { code: error.code }),
    })
  })

  app.addHook('onRequest', async (_request, reply) => {
    reply.header('cache-control', 'no-store')
    reply.header('x-content-type-options', 'nosniff')
    // The app is served from another origin: without this the browser hides Retry-After from the page (it is not CORS-safelisted).
    reply.header('access-control-expose-headers', 'Retry-After')
  })
  // Server-Timing: durations only (no identifiers, tokens or query text). Browser DevTools shows it in the Timing tab, which
  // separates the token check and the member lookup from the data handler without any extra logging.
  app.decorateRequest('timing', null)
  app.addHook('onRequest', async request => { request.timing = {} })
  app.addHook('onSend', async (request, reply, payload) => {
    const marks = request.timing ?? {}
    const parts = Object.entries(marks).map(([name, ms]) => `${name};dur=${ms.toFixed(1)}`)
    parts.push(`total;dur=${(reply.elapsedTime ?? 0).toFixed(1)}`)
    reply.header('server-timing', parts.join(', '))
    return payload
  })

  await app.register(rateLimit, {
    // CORS preflights (OPTIONS) are answered without auth or data access, so they get their own bucket and cannot use up the
    // per-IP allowance of real data requests. The data limit stays 60/min; preflights are capped separately.
    max: request => request.routeOptions.config.healthCheck ? 120 : request.routeOptions.config.access === 'preflight' ? 120 : 60,
    keyGenerator: request => request.routeOptions.config.healthCheck ? `health:${request.ip}`
      : request.routeOptions.config.access === 'preflight' ? `preflight:${request.ip}` : request.ip,
    timeWindow: 60_000,
    cache: 5000,
  })

  if (privateOnly) app.addHook('onRequest', async (request, reply) => {
    if (!request.routeOptions.config?.healthCheck && !request.routeOptions.config?.localFred) {
      return reply.code(404).send({ error: 'Not Found' })
    }
  })

  if (!privateOnly && ociMonitorStatus) registerOciMonitorStatus(app, ociMonitorStatus)

  if (!privateOnly && ociMonitorWeb) app.register(registerOciMonitorWeb, { ...ociMonitorStatus, ...ociMonitorWeb })

  if (membership) {
    app.decorateRequest('memberUser', null)
    const EARLY_LOOKUPS = 8
    let earlyLookups = 0
    const limitMember = app.createRateLimit({
      max: memberRateLimit, keyGenerator: request => 'member:' + request.memberUser.id,
    })
    // Consent has its own, smaller allowance: screens that read a lot of data must not keep a withdrawal from being stored.
    const limitConsent = app.createRateLimit({
      max: consentRateLimit, keyGenerator: request => 'consent:' + request.memberUser.id,
    })
    const consentRoute = { quota: 'consent', rateLimit: { max: consentRateLimit } }
    app.addHook('onRequest', async (request, reply) => {
      const access = request.routeOptions.config?.access
      if (request.routeOptions.config?.healthCheck || request.routeOptions.config?.ociMonitorStatus || access === 'preflight') return
      const authorization = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(request.headers.authorization ?? '')
      const token = authorization?.[1]
      const verifyStart = performance.now()
      // The member lookup starts while the token is being checked (one round trip saved). Its result is used only when the
      // verified user is exactly the claimed id; a failed or mismatching lookup is simply repeated below.
      // At most EARLY_LOOKUPS run at once, so a flood of well-formed but forged tokens cannot multiply the upstream load;
      // beyond that the lookup simply happens after the token check, as it did before.
      const claimed = token && access !== 'session' && earlyLookups < EARLY_LOOKUPS ? membership.claimedSubject?.(token) : null
      if (claimed) earlyLookups++
      const early = claimed ? membership.read(claimed).then(member => ({ member }), () => null).finally(() => { earlyLookups-- }) : null
      const user = token && await membership.verify(token)
      request.timing.token = performance.now() - verifyStart
      if (!user) return reply.header('www-authenticate', 'Bearer').code(401).send({ code: 'AUTH_REQUIRED' })

      request.memberUser = user
      const limit = await (request.routeOptions.config?.quota === 'consent' ? limitConsent : limitMember)(request)
      if (limit.isExceeded) return reply.header('retry-after', Math.max(1, Math.ceil(limit.ttl / 1000)))
        .code(429).send({ code: 'MEMBER_RATE_LIMITED' })
      if (access === 'session') return
      const memberStart = performance.now()
      const answer = early && user.id === claimed ? await early : null
      const member = answer ? answer.member : await membership.read(user.id)
      request.timing.member = performance.now() - memberStart
      if (member?.status !== 'approved') return reply.code(403).send({ code: 'MEMBER_NOT_APPROVED' })
      if ((access === 'admin' || ownerOnly) && !membership.isAdmin(user.id)) {
        return reply.code(403).send({ code: ownerOnly && access !== 'admin' ? 'OWNER_ONLY_MODE' : 'ADMIN_REQUIRED' })
      }
    })

    app.options('/api/v1/*', { config: { access: 'preflight' } }, async (_request, reply) => reply
      .header('access-control-allow-methods', 'GET, HEAD, POST, PATCH, DELETE, OPTIONS')
      .header('access-control-allow-headers', 'Authorization, Content-Type')
      .header('access-control-max-age', '600').code(204).send())
    app.get('/api/v1/watchlist', { schema: { querystring: noQuery } }, async request =>
      ({ items: await membership.watchlist(request.memberUser.id) }))
    app.post('/api/v1/watchlist', { schema: { querystring: noQuery, body: {
      type: 'object', additionalProperties: false, required: ['items'],
      properties: { items: { type: 'array', minItems: 1, maxItems: 100, items: favoriteSchema } },
    } } }, async (request, reply) => {
      const unique = new Map()
      for (const item of request.body.items) {
        const key = JSON.stringify([item.market, item.symbol])
        if (!unique.has(key)) unique.set(key, item)
      }
      await membership.addFavorites(request.memberUser.id, [...unique.values()])
      return reply.code(204).send()
    })
    app.delete('/api/v1/watchlist/:market/:exchange/:symbol', {
      schema: { querystring: noQuery, params: favoriteSchema },
    }, async (request, reply) => {
      await membership.deleteFavorite(request.memberUser.id, request.params)
      return reply.code(204).send()
    })
    app.get('/api/v1/consent/analytics', { config: consentRoute, schema: { querystring: noQuery } }, async request =>
      membership.analyticsConsent(request.memberUser.id))
    app.post('/api/v1/consent/analytics', { config: consentRoute, schema: { querystring: noQuery, body: {
      type: 'object', additionalProperties: false, required: ['granted', 'policyVersion', 'revision'],
      // enum without a type: Ajv would otherwise turn 1, "true" or null into a recorded choice.
      properties: { granted: { enum: [true, false] }, policyVersion: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        revision: { type: 'integer', minimum: 0, maximum: 2147483647 } },
    } } }, async request =>
      membership.saveAnalyticsConsent(request.memberUser.id, request.body.granted, request.body.policyVersion, request.body.revision))
    registerPortfolio(app, { membership,
      rateHistory: () => providerHealth.observe('fx', () => fx.history('USD/KRW', '1Y')) })
    registerJournal(app, { membership })
    registerValuations(app, { membership, everyMs: valuationEveryMs, job: valuationEveryMs > 0 ? createValuationJob({ membership,
      krx: memberKrx, memberUs: usValuation, rateHistory: () => fx.history('USD/KRW', '1Y'),
      // Owner accounts only: symbols the shared collection lacks are closed from the owner's Toss daily history.
      ownerClose: async (symbol, session) => {
        const found = tossUsHistory && toss?.enabled && toss.configured ? await tossUsHistory(symbol) : null
        return found?.history?.rawCloses?.find(([day]) => day === session)?.[1] ?? null
      },
      log: entry => console.info(JSON.stringify(entry)) }) : null })
    registerChallenge(app, { membership, toss, clock: challengeClock, ...(challengeFills !== undefined && { fillsEnabled: challengeFills }), settleEveryMs: challengeSettleMs,
      rateHistory: () => providerHealth.observe('fx', () => fx.history('USD/KRW', '1Y')),
      log: entry => app.log.warn(entry) })
    registerOrders(app, { membership, toss, clock: challengeClock, ...(challengeFills !== undefined && { fillsEnabled: challengeFills }), everyMs: orderEveryMs,
      rateHistory: () => providerHealth.observe('fx', () => fx.history('USD/KRW', '1Y')),
      log: entry => app.log.warn(entry) })
    app.get('/api/v1/session', {
      config: { access: 'session' }, schema: { querystring: noQuery },
    }, async request => {
      const user = request.memberUser
      const member = await membership.register(user)
      return { userId: user.id, email: user.email, status: member.status,
        admin: member.status === 'approved' && membership.isAdmin(user.id) }
    })
    const pageProperties = {
      page: { type: 'integer', minimum: 1, maximum: 100000, default: 1 },
      status: { enum: memberStatuses },
    }
    app.get('/api/v1/admin/providers', {
      config: { access: 'admin' }, schema: { querystring: noQuery },
    }, () => ({ ...providerHealth.snapshot(), access: accessSnapshot() }))
    app.get('/api/v1/admin/members', {
      config: { access: 'admin' },
      schema: { querystring: { type: 'object', additionalProperties: false,
        properties: pageProperties } },
    }, async request => membership.list(request.query.page, request.query))
    app.post('/api/v1/admin/members/search', {
      config: { access: 'admin' },
      schema: { querystring: noQuery, body: { type: 'object', additionalProperties: false, required: ['email'],
        properties: { ...pageProperties, email: { type: 'string', maxLength: 254, pattern: '^[^\\s@]+@[^\\s@]+$' } } } },
    }, async request => membership.list(request.body.page, request.body))
    app.patch('/api/v1/admin/members/:id', {
      config: { access: 'admin' },
      schema: {
        querystring: noQuery,
        params: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: uuidPattern } } },
        body: { type: 'object', additionalProperties: false, required: ['status', 'expectedStatus'],
          properties: {
            status: { enum: memberStatuses },
            expectedStatus: { enum: memberStatuses },
          } },
      },
    }, async (request, reply) => {
      const id = request.params.id.toLowerCase()
      if (membership.isAdmin(id)) return reply.code(409).send({ code: 'ADMIN_STATUS_PROTECTED' })
      const { status, expectedStatus } = request.body
      if (status === 'pending' && expectedStatus !== 'approved') {
        return reply.code(409).send({ code: 'MEMBER_STATUS_CONFLICT' })
      }
      const member = await membership.update(id, status, expectedStatus, request.memberUser.id)
      if (!member) return reply.code(409).send({ code: 'MEMBER_STATUS_CONFLICT' })
      return member
    })
  }

  app.setNotFoundHandler(async (_request, reply) => reply.code(404).send({ error: 'Not Found' }))

  async function sendMarket(reply, key, policy, load) {
    const result = await cache.get(key, policy, load)
    if (result.asOf !== null) {
      reply.header('x-market-as-of', result.asOf).header('x-market-stale', String(result.stale))
    }
    return reply
      .header('x-cache-stored-at', result.storedAt)
      .type('application/json')
      .send(result.body)
  }

  app.get('/health', {
    config: { healthCheck: true },
    schema: { querystring: noQuery },
  }, async () => ({ status: 'ok' }))

  app.get('/api/v1/economy/indicators', {
    exposeHeadRoute: false,
    config: { localFred: true },
    schema: { querystring: noQuery },
  }, async (request, reply) => {
    if (membership && memberFred) return memberFred()
    if (membership || !getEconomyIndicators) {
      return reply.code(503).send({ code: 'FRED_DISABLED', error: 'FRED integration is disabled' })
    }
    const forwarded = Object.keys(request.headers).some(name =>
      name === 'forwarded' || name === 'x-real-ip' || name.startsWith('x-forwarded-'))
    const authorization = Buffer.from(request.headers.authorization ?? '')
    if (request.raw.socket.remoteAddress !== '127.0.0.1' || request.headers.host !== '127.0.0.1:3001' || forwarded ||
      authorization.length !== privateAuthorization.length || !timingSafeEqual(authorization, privateAuthorization)) {
      return reply.code(404).send({ error: 'Not Found' })
    }
    return getEconomyIndicators()
  })

  if (membership) registerReferenceQuotes(app, { membership, quotes: referenceQuotes })

  app.get('/api/v1/fx/latest', { schema: { querystring: noQuery } }, () => providerHealth.observe('fx', () => fx.latest()))

  app.get('/api/v1/fx/history', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        required: ['base', 'quote'],
        properties: {
          base: { type: 'string', enum: fxCurrencies },
          quote: { type: 'string', enum: fxCurrencies },
          period: { type: 'string', enum: fxPeriods, default: '1M' },
        },
      },
    },
  }, async (request, reply) => {
    const { base, quote, period } = request.query
    const pair = `${base}/${quote}`
    if (base === quote) return reply.code(400).send({ code: 'UNSUPPORTED_CURRENCY_PAIR' })
    return providerHealth.observe('fx', () => fx.history(pair, period))
  })

  app.get('/api/v1/economy/korea', { schema: { querystring: noQuery } }, () => providerHealth.observe('ecos', ecos))

  app.get('/api/v1/economy/calendar', { schema: { querystring: noQuery } }, () => economicCalendar())
  app.get('/api/v1/economy/treasury-yields', { schema: { querystring: noQuery } }, () => treasuryYields())
  app.get('/api/v1/economy/indicators/:group', {
    schema: { querystring: noQuery, params: {
      type: 'object', additionalProperties: false, required: ['group'],
      properties: { group: { type: 'string', enum: Object.keys(fredGroups) } },
    } },
  }, async (request, reply) => {
    if (membership && memberFred && memberFredGroups) return memberFredGroups(request.params.group)
    return reply.code(503).send({ code: 'FRED_DISABLED', error: 'FRED integration is disabled' })
  })

  const searchTerm = { type: 'string', minLength: 1, maxLength: 64, pattern: '^[^\\s].*$' }
  app.get('/api/v1/disclosures/kr', {
    schema: { querystring: {
      type: 'object', additionalProperties: false,
      oneOf: [
        { required: ['q'], not: { anyOf: [{ required: ['corpCode'] }, { required: ['year'] }, { required: ['period'] }] } },
        { required: ['corpCode'], not: { anyOf: [{ required: ['q'] }, { required: ['page'] }] }, dependencies: { period: ['year'], year: ['period'] } },
      ],
      properties: {
        q: searchTerm,
        page: { type: 'integer', minimum: 1, maximum: 100000 },
        corpCode: { type: 'string', pattern: '^[0-9]{8}$' },
        year: { type: 'string', pattern: '^(201[5-9]|20[2-9][0-9])$' },
        period: { type: 'string', enum: Object.keys(dartPeriods) },
      },
    } },
  }, request => providerHealth.observe('dart', () => dart(request.query)))
  app.addHook('onReady', async () => {
    // The company catalog loads at start, not inside the first member request. Its result is the DART health row's evidence
    // after a restart (the same single download as before, no extra request).
    if (!warmProviders || typeof dart.catalogCompanies !== 'function') return void dart.warm?.()
    void providerHealth.observe('dart', async () => {
      const companies = await dart.catalogCompanies()
      return withHealthMetadata({ companies: [], catalogSize: companies.length }, { attempted: true, usedCache: false })
    }).catch(() => {})
    // One ECOS load (3 requests) per start; it fills the 5-minute cache the first member view would otherwise fetch.
    void providerHealth.observe('ecos', ecos).catch(() => {})
  })

  if (membership && dart.collectFinancials) {
    app.post('/api/v1/financials/kr/:symbol/collect', {
      config: { access: 'admin' },
      schema: { querystring: noQuery, params: {
        type: 'object', additionalProperties: false, required: ['symbol'],
        properties: { symbol: { type: 'string', pattern: '^[0-9A-Z]{6}$' } },
      } },
    }, request => dart.collectFinancials(request.params.symbol))
  }
  if (membership && dart.collectionQueue) {
    const queue = dart.collectionQueue
    const symbolParams = { type: 'object', additionalProperties: false, required: ['symbol'], properties: { symbol: { type: 'string', pattern: '^[0-9A-Z]{6}$' } } }
    app.addHook('onReady', async () => { await dart.startCollection().catch(() => app.log.warn('DART collection queue restore failed')) })
    app.addHook('preClose', async () => { await (dart.stopCollection?.() ?? queue.stop()) })
    app.post('/api/v1/financials/kr/:symbol/enqueue', { config: { access: 'admin' }, schema: { params: symbolParams, querystring: { type: 'object', additionalProperties: false,
      properties: { priority: { enum: ['watchlist', 'viewed', 'index', 'other'], default: 'other' } } } } },
    request => queue.enqueue(request.params.symbol, request.query.priority))
    app.get('/api/v1/financials/kr/collection/status', { config: { access: 'admin' }, schema: { querystring: noQuery } }, () => ({ ...queue.status(), filingCheck: dart.filingStatus?.() ?? null }))
    if (memberKrx?.listIssues) {
      // Candidate registry only. Never written to disk by the API and never loadable as the live registry.
      app.get('/api/v1/financials/kr/issuer-candidates', { config: { access: 'admin' }, schema: { querystring: noQuery } }, async () =>
        buildIssuerCandidates({ krxIssues: await memberKrx.listIssues(), dartCompanies: await dart.catalogCompanies(), generatedAt: new Date().toISOString() }))
    }
  }

  let fundamentalsProvider
  let marketDateFor
  const readFinancials = dart.readCachedFinancials ?? dart.collectFinancials?.readCached
  if (membership && readFinancials && memberKrx?.cachedMarketObservation) {
    const readMarket = createIssuerMarketReader(memberKrx, issuerCoverage,
      async (symbol, date) => (await readFinancials(symbol, date)).shareholder?.shares ?? null)
    const baseFundamentals = createFundamentalsProvider({ readFinancials, readMarket })
    // Both the fundamentals route and the analysis route read through this wrapper (after the admin gate), so viewing
    // either registers the collection. Registration is deduplicated by the queue and can never fail the read itself.
    const fundamentals = (symbol, date) => {
      // ETF/ETN are funds, not DART companies: never queued for company financials.
      void Promise.resolve(memberKrx?.productOf?.(symbol)).then(product => { if (!product) dart.collectionQueue?.enqueue(symbol, 'viewed') })
        .catch(() => { /* queue problems must not break the financial read */ })
      return baseFundamentals(symbol, date)
    }
    if (financialStorageEnabled && membership.stageFundamentals) {
      // Registry changes affect the live valuation only; snapshot publication retains its existing inputs.
      const sync = createFinancialStorage({ readFinancials, readMarket: createIssuerMarketReader(memberKrx),
        stage: payload => membership.stageFundamentals(payload) })
      app.post('/api/v1/financials/kr/:symbol/storage-sync', {
        config: { access: 'admin' },
        schema: { querystring: noQuery, params: {
          type: 'object', additionalProperties: false, required: ['symbol'],
          properties: { symbol: { type: 'string', pattern: '^[0-9A-Z]{6}$' } },
        } },
      }, request => sync(request.params.symbol))
    }
    app.get('/api/v1/financials/kr/:symbol/fundamentals', {
      config: { access: 'admin' },
      schema: {
        params: { type: 'object', additionalProperties: false, required: ['symbol'],
          properties: { symbol: { type: 'string', pattern: '^[0-9A-Z]{6}$' } } },
        querystring: { type: 'object', additionalProperties: false,
          properties: { asOf: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } } },
      },
    }, request => fundamentals(request.params.symbol, request.query.asOf))
    fundamentalsProvider = fundamentals
    // Owner workspace: business areas and one-line summary from the cached DART data only (never a live DART call).
    const profiles = createCompanyProfiles({ readFinancials })
    app.post('/api/v1/companies/kr/profiles', {
      config: { access: 'admin' },
      schema: { querystring: noQuery, body: { type: 'object', additionalProperties: false, required: ['symbols'],
        properties: { symbols: { type: 'array', minItems: 1, maxItems: 50, uniqueItems: true, items: { type: 'string', pattern: '^[0-9A-Z]{6}$' } } } } },
    }, request => profiles(request.body.symbols))
    // The newest KRX trading date actually collected for this issue: valuation needs a same-date market cap.
    marketDateFor = async symbol => {
      const issue = await memberKrx.cachedIssue?.(symbol)
      return issue ? (await memberKrx.cachedMarketObservation(issue))?.tradingDate ?? null : null
    }
  }

  if (membership) {
    // Owner workspace: stored AI company comments (written in batches, never generated at request time).
    const comments = createCompanyComments()
    app.post('/api/v1/companies/comments', {
      config: { access: 'admin' },
      schema: { querystring: noQuery, body: { type: 'object', additionalProperties: false, required: ['listings'],
        properties: { listings: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['market', 'symbol'],
          properties: { market: { enum: ['KR', 'US'] }, symbol: { type: 'string', pattern: '^[0-9A-Z]{1,10}(?:-[A-Z0-9]{1,5})?$' } } } } } } },
    }, request => comments(request.body.listings))
    // Admin-only, like the fundamentals it is derived from, until the redistribution scope is reviewed.
    const analysis = createAnalysisProvider({ fundamentals: fundamentalsProvider, sec, marketDate: marketDateFor })
    app.get('/api/v1/financials/:market/:symbol/analysis', {
      config: { access: 'admin' },
      schema: { querystring: noQuery, params: { type: 'object', additionalProperties: false, required: ['market', 'symbol'],
        properties: { market: { enum: ['kr', 'us'] }, symbol: { type: 'string', pattern: '^[0-9A-Z]{1,10}(?:-[A-Z0-9]{1,5})?$' } } } },
    }, (request, reply) => request.params.market === 'kr' && !/^[0-9A-Z]{6}$/.test(request.params.symbol)
      ? reply.code(400).send({ code: 'INVALID_KR_SYMBOL' }) : analysis(request.params.market, request.params.symbol))
  }

  app.get('/api/v1/market/snapshot', {
    schema: { querystring: noQuery },
  }, async (request, reply) => {
    if (localIndexResearch && isLocalResearchRequest(request)) {
      return sendMarket(reply, 'snapshot:local', policies.snapshot, localIndexResearch)
    }
    if (memberSnapshot) return sendMarket(reply, 'snapshot:member', policies.snapshot, memberSnapshot)
    return sendMarket(reply, 'snapshot', policies.snapshot, provider?.snapshot ?? unavailableSnapshot)
  })

  // Owner-only US master and daily history (Toss). Built once; every use below is behind the owner check.
  const usMaster = toss && createUsMaster({ toss, file: usMasterFile, log: entry => { if (logger) console.info(JSON.stringify(entry)) } })
  const tossUsHistory = usMaster && createTossUsHistory({ toss, master: usMaster })
  const industries = createIndustries({ profiles: readFinancials && createCompanyProfiles({ readFinancials }), sec })
  if (membership) app.post('/api/v1/market/watchlist/industries', {
    schema: { querystring: noQuery, body: {
      type: 'object', additionalProperties: false, required: ['items'],
      properties: { items: { type: 'array', minItems: 1, maxItems: 100, items: favoriteSchema } },
    } },
  }, request => industries(request.body.items))

  if (membership) app.post('/api/v1/market/watchlist/observations', {
    schema: { querystring: noQuery, body: {
      type: 'object', additionalProperties: false, required: ['items'],
      properties: { items: { type: 'array', minItems: 1, maxItems: 20, items: favoriteSchema } },
    } },
  }, async request => {
    const { items } = request.body
    const krx = krxFor(request)
    const symbols = [...new Set(items.filter(item => item.market === 'KR').map(item => item.symbol))]
    // KOSPI/KOSDAQ stocks and ETF/ETN products; each catalog answers only for its own codes.
    const domestic = krx && symbols.length ? await Promise.allSettled(['KOSPI', 'KOSDAQ', 'ETF', 'ETN'].map(market =>
      krx.stocks({ market, symbols }))) : []
    const stocks = domestic.flatMap(result => result.status === 'fulfilled' ? result.value.items : [])
    // Last 20 confirmed closes for the list sparklines, in the same request (no per-symbol history calls).
    const recent = new Map()
    if (typeof krx?.recentCloses === 'function') await Promise.all([...new Set(stocks.map(stock => stock.market))].map(async market => {
      const codes = stocks.filter(stock => stock.market === market).map(stock => stock.symbol)
      for (const [symbol, series] of await krx.recentCloses(market, codes).catch(() => [])) recent.set(symbol, series)
    }))
    // The owner's watchlist feeds the existing collection queue (deduplicated there). Other members never spend the budget.
    // ETF/ETN codes are funds without DART company financials and are not queued.
    if (dart.collectionQueue && membership.isAdmin(request.memberUser?.id)) {
      const funds = new Set(stocks.filter(stock => stock.product).map(stock => stock.symbol))
      for (const symbol of symbols) if (!funds.has(symbol)) dart.collectionQueue.enqueue(symbol, 'watchlist')
    }
    // KRX trades cover KOSPI/KOSDAQ common stocks only. Other KR listings (REITs, SPACs, KONEX, …) take their name from the
    // DART company catalog when it is already in memory or arrives within 1.5 s; ETFs/ETNs are not DART companies.
    const unmatched = symbols.filter(symbol => stocks.filter(stock => stock.symbol === symbol).length !== 1)
    const dartNames = new Map()
    if (unmatched.length && typeof dart.catalogCompanies === 'function') {
      let timer
      const companies = await Promise.race([dart.catalogCompanies().catch(() => []),
        new Promise(resolve => { timer = setTimeout(resolve, 1500, []) })]).finally(() => clearTimeout(timer))
      for (const company of Array.isArray(companies) ? companies : []) {
        if (unmatched.includes(company?.ticker) && typeof company.name === 'string' && company.name.trim()) dartNames.set(company.ticker, company.name.trim())
      }
    }
    return { items: await Promise.all(items.map(async item => {
      if (item.market === 'KR') {
        const matches = stocks.filter(stock => stock.symbol === item.symbol)
        if (matches.length !== 1) return dartNames.has(item.symbol)
          ? { listing: item, name: dartNames.get(item.symbol), segment: 'KRX', currency: 'KRW' } : { listing: item }
        const { name, market, quote, product, details } = matches[0]
        const catalog = domestic.find(result => result.status === 'fulfilled' && result.value.market === market)?.value
        return { listing: item, name, segment: market, currency: 'KRW', quote,
          regular: catalog?.trades, afterHours: catalog?.afterHours, ...(product && { product, details }),
          ...(recent.has(item.symbol) && { recent: recent.get(item.symbol) }) }
      }
      let [daily, live] = await Promise.all([memberUs?.stock(item.symbol).catch(() => null), usIntraday?.quote(item.symbol).catch(() => null)])
      // The owner's own list also shows symbols yfinance has not collected. Other members never reach Toss.
      if (!daily?.quote && tossUsHistory && toss.enabled && toss.configured && membership.isAdmin(request.memberUser?.id)) {
        const fallback = await tossUsHistory(item.symbol).catch(() => null)
        if (fallback?.quote) daily = fallback
      }
      const quote = daily?.quote
      const bars = daily?.history?.bars?.slice(-20) ?? []
      return { listing: item, ...(bars.length > 1 && { recent: { closes: bars.map(bar => bar.close), from: bars[0].tradingDate, to: bars.at(-1).tradingDate } }),
        ...(quote && {
        currency: 'USD',
        // 'stale': the collector failed or is late for this symbol, so the close must not read as the latest one.
        quote: { price: quote.close, changePercent: quote.changePercent, tradingDate: quote.tradingDate, ...(daily.status === 'stale' && { delayed: true }) },
      }), ...(live && memberUs && { currency: 'USD', live: { price: live.price, changePercent: live.changePercent, observedAt: live.observedAt, session: live.session, source: live.source } }) }
    })) }
  })

  app.get('/api/v1/market/kr/stocks', {
    schema: { querystring: {
      type: 'object', required: ['market'], additionalProperties: false,
      not: { required: ['q', 'symbol'] },
      properties: {
        market: { enum: ['KOSPI', 'KOSDAQ', 'ETF', 'ETN'] },
        q: { type: 'string', minLength: 1, maxLength: 64, pattern: '\\S' },
        symbol: { type: 'string', pattern: '^[0-9A-Z]{6}$' },
      },
    } },
  }, async (request, reply) => {
    const krx = krxFor(request)
    if (!krx) {
      return reply.code(503).send({ code: 'KRX_LOCAL_PROVIDER_DISABLED' })
    }
    return krx.stocks(request.query)
  })

  app.get('/api/v1/market/kr/stocks/:symbol/history', {
    schema: { querystring: noQuery, params: { type: 'object', required: ['symbol'],
      properties: { symbol: { type: 'string', pattern: '^[0-9A-Z]{6}$' } } } },
  }, async (request, reply) => {
    const krx = krxFor(request)
    if (!krx) return reply.code(503).send({ code: 'KRX_LOCAL_PROVIDER_DISABLED' })
    const result = await krx.stockHistory(request.params.symbol)
    return result ?? reply.code(404).send({ code: 'KRX_LISTING_NOT_FOUND' })
  })

  // Official KOSPI/KOSDAQ daily closes for the scorecard benchmark. Owner/admin only: the KRX OPEN API terms
  // (article 11-2) do not allow passing the data on to third parties.
  if (membership && memberKrx?.indexHistory) {
    app.get('/api/v1/market/kr/indices/:id/history', {
      config: { access: 'admin' },
      schema: { querystring: noQuery, params: { type: 'object', required: ['id'], properties: { id: { enum: ['kospi', 'kosdaq'] } } } },
    }, request => memberKrx.indexHistory(request.params.id.toUpperCase()))
  }

  app.get('/api/v1/market/kr/overview', {
    schema: { querystring: noQuery },
  }, async (request, reply) => {
    const krx = krxFor(request)
    if (!krx) return reply.code(503).send({ code: 'KRX_LOCAL_PROVIDER_DISABLED' })
    return krx.overview()
  })

  app.get('/api/v1/market/kr/sectors', { schema: { querystring: noQuery } }, async (request, reply) => {
    const krx = krxFor(request)
    // The configured KRX service set (index, daily trades, listings) has no industry or investor-type data.
    // A provider exposing `sectors()` is used when approved; otherwise this reports why it is unavailable.
    if (typeof krx?.sectors !== 'function') {
      if (toss?.enabled && toss.configured && membership?.isAdmin(request.memberUser?.id)) {
        const [rows, kospi, kosdaq] = await Promise.all([toss.sectorRankings({ market: 'KR', duration: '1d', type: 'MARKET_TRADING_AMOUNT' }),
          toss.marketInvestorTrading('KOSPI'), toss.marketInvestorTrading('KOSDAQ')])
        // Missing values stay null ("미제공"); no zero fill and no wall-clock trading date.
        const flow = value => ({ foreign: value?.foreign ?? null, institution: value?.institution ?? null, individual: value?.individual ?? null,
          tradingDate: value?.tradingDate ?? null, updatedAt: value?.updatedAt ?? null, provisional: value?.sameDay ?? null })
        return { source: 'Toss Securities (sectors: Toss classification, not an official industry index)', collectedAt: new Date().toISOString(),
          tradingDate: kospi?.tradingDate ?? kosdaq?.tradingDate ?? null, sectorBasis: 'toss-top-trading-amount-1d', flows: { KOSPI: flow(kospi), KOSDAQ: flow(kosdaq) },
          sectors: rows.filter(row => row.changePercent !== null).map(row => ({ name: row.name, market: 'TOSS', changePercent: row.changePercent, turnover: row.tradingAmount })) }
      }
      return reply.code(503).send({ code: 'KRX_SECTORS_UNSUPPORTED' })
    }
    return krx.sectors()
  })

  app.get('/api/v1/market/kr/stocks/:symbol/flows', {
    schema: { querystring: noQuery, params: { type: 'object', required: ['symbol'],
      properties: { symbol: { type: 'string', pattern: '^[0-9A-Z]{6}$' } } } },
  }, async (request, reply) => {
    const krx = krxFor(request)
    if (typeof krx?.investorFlows !== 'function') {
      if (toss?.enabled && toss.configured && membership?.isAdmin(request.memberUser?.id)) {
        const rows = await toss.investorTrading(request.params.symbol, { count: 60 })
        return { symbol: request.params.symbol, source: 'Toss Securities Open API', collectedAt: new Date().toISOString(), unit: 'shares', currency: 'KRW', rows }
      }
      return reply.code(503).send({ code: 'INVESTOR_FLOWS_UNSUPPORTED' })
    }
    return krx.investorFlows(request.params.symbol)
  })

  // Signal screener: approved members only; the KOSPI-relative signals use the owner-only feed and stay with the owner.
  if (membership && (memberKrx?.screenerSeries || memberUs?.screenerSeries)) {
    const log = entry => console.info(JSON.stringify(entry))
    const discovery = createDiscovery({ file: discoveryFile, log })
    const themes = createThemeAnalysis(new Map(companyComments.filter(item => item.market === 'KR' && item.themes?.length).map(item => [item.symbol, item.themes])))
    const screener = createScreener({ krx: memberKrx?.screenerSeries ? memberKrx : undefined, memberUs: memberUs?.screenerSeries ? memberUs : undefined, toss, discovery, themes, log })
    // Admin-only like the classification it is computed from. Reads what the batch run stored.
    app.get('/api/v1/discovery/themes', { config: { access: 'admin' }, schema: { querystring: noQuery } }, () => themes.view())
    // Auto-discovery only reads what the screener's batch run stored: a request here never calculates.
    app.get('/api/v1/discovery', { schema: { querystring: noQuery } }, () => discovery.view({
      supported: { KR: Boolean(memberKrx?.screenerSeries), US: Boolean(memberUs?.screenerSeries) },
      stale: { KR: memberKrx?.screenerStale && (() => memberKrx.screenerStale()) },
    }))
    // Paper auto-trading reads the daily bars and the discovery result this process already holds; it calls no outside service.
    const toBars = bars => bars.map(({ tradingDate, open, high, low, close, volume }) => ({ date: tradingDate, open, high, low, close, volume }))
    const autoTrader = createAutoTrader({ membership, log,
      candidates: async market => {
        const view = (await discovery.view({
          supported: { KR: Boolean(memberKrx?.screenerSeries), US: Boolean(memberUs?.screenerSeries) },
          stale: { KR: memberKrx?.screenerStale && (() => memberKrx.screenerStale()) } })).markets[market]
        return view?.rows ? { status: view.status, tradingDate: view.tradingDate, partial: Boolean(view.partial), rows: view.rows } : null
      },
      load: async (market, symbol) => {
        if (market === 'KR') {
          const data = await memberKrx?.stockHistory(symbol)
          // These reasons describe the collection clock, not the bars: KRX publishes a session the next morning at the earliest, so
          // one of them is set almost all the time. The runner compares the last bar's date with the day it judges itself.
          if (!data || !krxClockReasons.has(data.reason ?? null) || data.history?.completeness !== 'complete') return { reason: 'unavailable' }
          // A series that stops at a missing or halted session hides what happened across the gap (a split, for one): the runner treats
          // the first bar after it as a price-basis break for any position entered earlier.
          const halted = data.stoppedReason === 'missing-observation' || data.coverage?.shortfallReason === 'no-trade'
          return { name: data.name, exchange: 'XKRX', board: data.market, bars: toBars(data.history.bars), gapBefore: halted && data.stoppedAt ? data.history.bars[0]?.tradingDate ?? null : null }
        }
        const data = await memberUs?.stock(symbol)
        if (!data || data.status === 'unavailable' || data.reason || data.history?.completeness !== 'complete') return { reason: 'unavailable' }
        // Strategy bars are dividend-adjusted; a fill is booked at the real, unadjusted prices of its session.
        const raw = await memberUs.executionBars?.(symbol)
        return { name: symbol, exchange: 'XNAS', board: null, bars: toBars(data.history.bars), execBars: raw ?? null }
      } })
    registerAutoTrading(app, { membership, trader: autoTrader, enabled: autoTradeEnabled, everyMs: autoTradeEveryMs })
    const owner = request => Boolean(membership.isAdmin(request.memberUser?.id))
    // Signals follow newly collected bars without waiting for a member to open the screen. The check reads saved
    // files only, and a market is recalculated only when its data version changed.
    if (warmProviders) {
      const warm = () => { void screener().catch(() => app.log.warn('Screener refresh failed')) }
      let first, timer
      app.addHook('onReady', async () => {
        first = setTimeout(warm, 60_000)
        timer = setInterval(warm, 5 * 60_000)
        first.unref()
        timer.unref()
      })
      app.addHook('preClose', async () => { clearTimeout(first); clearInterval(timer) })
    }
    app.get('/api/v1/screener', { schema: { querystring: { type: 'object', additionalProperties: false,
      properties: { watch: { type: 'string', maxLength: 2000, pattern: '^(KR:[0-9A-Z]{6}|US:[A-Z][A-Z0-9-]{0,15})(,(KR:[0-9A-Z]{6}|US:[A-Z][A-Z0-9-]{0,15}))*$' } } } } },
    async request => overviewView(await screener(), { owner: owner(request), watch: request.query.watch?.split(',') ?? [] }))
    app.get('/api/v1/screener/signals/:id', { schema: { querystring: noQuery, params: { type: 'object', required: ['id'],
      properties: { id: { enum: signals.map(signal => signal.id) } } } } },
    async request => listView(await screener(), { owner: owner(request), signal: request.params.id }))
    app.get('/api/v1/screener/states/:state', { schema: { querystring: noQuery, params: { type: 'object', required: ['state'],
      properties: { state: { enum: Object.keys(stateNames) } } } } },
    async request => listView(await screener(), { owner: owner(request), state: request.params.state, limit: 200 }))
  }

  const usOverview = memberUs && createUsOverview({ memberUs, intraday: usIntraday })
  app.get('/api/v1/market/us/overview', { schema: { querystring: noQuery } }, async (request, reply) => {
    if (!usOverview) return reply.code(503).send({ code: 'US_MARKET_NOT_CONFIGURED' })
    return sendMarket(reply, 'us-overview', policies.snapshot, () => usOverview().then(data => ({ data, asOf: null })))
  })

  // VIX (Cboe daily close): owner/admin only, checked by the onRequest hook from the verified token and the member
  // registry before this handler runs, so other members never reach Cboe. Kept out of the shared market cache; the
  // global no-store header keeps it out of browser and proxy caches. Unless CBOE_VIX_DAILY=1 it answers { enabled: false }
  // (200, so the owner's screen logs no failed request; the card is simply not shown).
  if (membership) {
    app.get('/api/v1/market/us/vix', { config: { access: 'admin' }, schema: { querystring: noQuery } }, async (_request, reply) => {
      if (!cboeVix) return { enabled: false }
      return { enabled: true, ...await cboeVix() }
    })
  }

  // ---- Toss Securities Open API (personal use, owner-only, read-only) ----
  // Every route requires the configured owner/admin account; Toss data is never served to other members.
  if (membership && toss) {
    const owner = { access: 'admin' }
    const symbolParam = { type: 'object', required: ['symbol'], properties: { symbol: { type: 'string', pattern: '^[A-Za-z0-9.-]{1,16}$' } } }
    const countQuery = { type: 'object', additionalProperties: false, properties: { count: { type: 'integer', minimum: 1, maximum: 100, default: 60 } } }
    const guard = async load => {
      try { return await load() } catch (error) {
        if (error instanceof ProviderError) throw error
        throw new ProviderError(502, 'TOSS_INVALID_RESPONSE')
      }
    }
    app.get('/api/v1/toss/us/search', { config: owner, schema: { querystring: { type: 'object', additionalProperties: false, required: ['q'],
      properties: { q: { type: 'string', maxLength: 64 }, type: { enum: Object.keys(searchTypes) } } } } }, request => usMaster.search(request.query.q, { type: request.query.type }))
    app.get('/api/v1/toss/us/names', { config: owner, schema: { querystring: { type: 'object', additionalProperties: false, required: ['symbols'],
      properties: { symbols: { type: 'string', maxLength: 2000, pattern: '^[A-Z][A-Z0-9-]{0,15}(,[A-Z][A-Z0-9-]{0,15}){0,99}$' } } } } },
    async request => ({ names: await usMaster.names(request.query.symbols.split(',')) }))
    app.get('/api/v1/toss/us/stocks/:symbol/history', { config: owner, schema: { querystring: noQuery,
      params: { type: 'object', required: ['symbol'], properties: { symbol: usTickerSchema } } } },
    request => guard(() => tossUsHistory(request.params.symbol)))
    // Owner-only US auto-discovery and signals. Nothing but these routes reaches the runner, so no other request can start it.
    const tossDiscovery = createTossUsDiscovery({ toss, master: usMaster, memberUs, files: tossDiscoveryFiles,
      log: entry => { if (logger) console.info(JSON.stringify(entry)) } })
    app.addHook('preClose', async () => { tossDiscovery.close() })
    app.get('/api/v1/toss/us/discovery', { config: owner, schema: { querystring: noQuery } }, () => tossDiscovery.discovery())
    app.get('/api/v1/toss/us/screener', { config: owner, schema: { querystring: { type: 'object', additionalProperties: false,
      properties: { watch: { type: 'string', maxLength: 2000, pattern: '^(KR:[0-9A-Z]{6}|US:[A-Z][A-Z0-9-]{0,15})(,(KR:[0-9A-Z]{6}|US:[A-Z][A-Z0-9-]{0,15}))*$' } } } } },
    request => tossDiscovery.overview({ watch: request.query.watch?.split(',') ?? [] }))
    app.get('/api/v1/toss/us/screener/signals/:id', { config: owner, schema: { querystring: noQuery, params: { type: 'object', required: ['id'],
      properties: { id: { enum: signals.map(signal => signal.id) } } } } },
    request => tossDiscovery.list({ signal: request.params.id }))
    app.get('/api/v1/toss/us/screener/states/:state', { config: owner, schema: { querystring: noQuery, params: { type: 'object', required: ['state'],
      properties: { state: { enum: Object.keys(stateNames) } } } } },
    request => tossDiscovery.list({ state: request.params.state, limit: 200 }))
    app.get('/api/v1/toss/status', { config: owner, schema: { querystring: noQuery } }, () => toss.status())
    app.get('/api/v1/toss/quotes', { config: owner, schema: { querystring: { type: 'object', additionalProperties: false, required: ['symbols'],
      properties: { symbols: { type: 'string', pattern: '^[A-Za-z0-9.-]{1,16}(,[A-Za-z0-9.-]{1,16}){0,49}$' } } } } },
    request => guard(async () => ({ asOf: new Date().toISOString(), source: 'Toss Securities Open API', quotes: await toss.quotes(request.query.symbols.split(',')) })))
    app.get('/api/v1/toss/candles/:symbol', { config: owner, schema: { params: symbolParam, querystring: { type: 'object', additionalProperties: false, properties: {
      interval: { enum: ['1m', '5m', '15m', '30m', '60m', '1d'], default: '1d' }, adjusted: { type: 'boolean', default: false },
      count: { type: 'integer', minimum: 1, maximum: 800, default: 200 }, tz: { enum: ['Asia/Seoul', 'America/New_York'], default: 'Asia/Seoul' } } } } },
    request => guard(async () => {
      const { interval, adjusted, count, tz } = request.query
      if (interval === '1d' || interval === '1m') return toss.candles(request.params.symbol, { interval, adjusted, count })
      const minutes = Number.parseInt(interval, 10)
      const raw = await toss.candles(request.params.symbol, { interval: '1m', adjusted, count: Math.min(800, count * minutes) })
      return { ...raw, interval, aggregatedFrom: '1m', bars: aggregateMinutes(raw.bars, minutes, { timeZone: tz }).slice(-count) }
    }))
    for (const [name, method] of [['investor-trading', 'investorTrading'], ['short-selling', 'shortSelling'], ['credit-trades', 'creditTrades'], ['securities-lending', 'securitiesLending']]) {
      app.get('/api/v1/toss/kr/stocks/:symbol/' + name, { config: owner, schema: { params: { type: 'object', required: ['symbol'],
        properties: { symbol: { type: 'string', pattern: '^[0-9A-Z]{6}$' } } }, querystring: countQuery } },
      request => guard(async () => ({ symbol: request.params.symbol, source: 'Toss Securities Open API', collectedAt: new Date().toISOString(),
        rows: await toss[method](request.params.symbol, { count: request.query.count }) })))
    }
    // Live prices: one backend socket serves every browser. The call registers interest (20 s lease) and returns the latest frames.
    if (tossStream) app.get('/api/v1/toss/stream/latest', { config: owner, schema: { querystring: { type: 'object', additionalProperties: false, properties: {
      v: { type: 'string', pattern: '^[A-Za-z0-9-]{8,40}$' },
      focus: { type: 'string', pattern: '^[A-Za-z0-9]{1,12}(,[A-Za-z0-9]{1,12}){0,4}$' },
      watch: { type: 'string', pattern: '^[A-Za-z0-9]{1,12}(,[A-Za-z0-9]{1,12}){0,19}$' } } } } }, request => {
      const split = value => value ? value.split(',') : []
      const focus = split(request.query.focus), watch = split(request.query.watch)
      tossStream.watch(request.query.v ?? request.memberUser?.id ?? 'owner', { focus, watch })
      return { asOf: new Date().toISOString(), source: 'Toss Securities Open API', stream: tossStream.status(), quotes: tossStream.read([...focus, ...watch]) }
    })
    app.get('/api/v1/toss/kr/indicators', { config: owner, schema: { querystring: noQuery } },
      () => guard(async () => {
        // One prices call for all four symbols; each symbol's daily bars (previous close) are cached for 10 minutes.
        const [indicators, session] = await Promise.all([toss.indicators(['KOSPI', 'KOSDAQ', 'KR_BOND_3Y', 'KR_BOND_10Y']),
          toss.krSession().catch(error => ({ phase: 'unknown', error: error?.code ?? 'TOSS_INVALID_RESPONSE' }))])
        return { source: 'Toss Securities Open API', collectedAt: new Date().toISOString(), session, indicators }
      }))
    app.get('/api/v1/toss/kr/indicators/:symbol/candles', { config: owner, schema: {
      params: { type: 'object', required: ['symbol'], properties: { symbol: { enum: ['KOSPI', 'KOSDAQ'] } } },
      querystring: { type: 'object', additionalProperties: false, properties: { interval: { enum: ['1m', '1d'], default: '1m' },
        count: { type: 'integer', minimum: 1, maximum: 400, default: 400 } } } } },
    request => guard(async () => {
      const { interval, count } = request.query
      const result = await toss.indicatorCandles(request.params.symbol, { interval, count })
      // Intraday view: only the latest trading day's minute bars, never stitched across sessions.
      const latest = interval === '1m' ? result.bars.at(-1)?.tradingDate ?? null : null
      return { ...result, collectedAt: new Date().toISOString(), tradingDate: latest,
        bars: latest ? result.bars.filter(bar => bar.tradingDate === latest) : result.bars }
    }))
    app.get('/api/v1/toss/sectors/rankings', { config: owner, schema: { querystring: { type: 'object', additionalProperties: false, properties: {
      market: { enum: ['KR', 'US'], default: 'KR' }, duration: { enum: ['1d', '1w', '1mo', '3mo', '6mo', '1y'], default: '1d' },
      type: { enum: ['TOP_GAINERS', 'MARKET_TRADING_AMOUNT'], default: 'TOP_GAINERS' } } } } },
    request => guard(async () => ({ source: 'Toss Securities sector classification (not an official industry index)', collectedAt: new Date().toISOString(),
      sectors: await toss.sectorRankings(request.query) })))
    app.get('/api/v1/toss/sectors/:sectorId/stocks', { config: owner, schema: {
      params: { type: 'object', required: ['sectorId'], properties: { sectorId: { type: 'string', pattern: '^[0-9]{1,10}$' } } },
      querystring: noQuery } },
    request => guard(async () => ({ collectedAt: new Date().toISOString(), stocks: await toss.sectorStocks(request.params.sectorId) })))
    app.get('/api/v1/toss/rankings', { config: owner, schema: { querystring: { type: 'object', additionalProperties: false, properties: {
      market: { enum: ['KR', 'US'], default: 'KR' }, duration: { enum: ['realtime', '1d', '1w', '1mo'], default: 'realtime' },
      type: { enum: ['MARKET_TRADING_AMOUNT', 'MARKET_TRADING_VOLUME', 'TOP_GAINERS', 'TOP_LOSERS'], default: 'MARKET_TRADING_AMOUNT' },
      count: { type: 'integer', minimum: 1, maximum: 100, default: 20 } } } } },
    request => guard(async () => {
      const result = await toss.rankings(request.query)
      // Toss rankings carry symbols only. US names come from the saved Toss listing master.
      if (request.query.market === 'US') {
        const code = symbol => typeof symbol === 'string' ? symbol.toUpperCase().replace(/\./g, '-') : ''
        const names = await usMaster.names(result.rankings.map(row => code(row.symbol)))
        return { source: 'Toss Securities Open API', ...result,
          rankings: result.rankings.map(row => ({ ...row, name: names[code(row.symbol)] ?? null, listedMarket: null })) }
      }
      // KR names come from the cached KRX listings; an unknown symbol stays unnamed.
      const issues = request.query.market === 'KR' ? await Promise.resolve(krxFor(request)?.listIssues?.()).catch(() => null) : null
      const known = new Map((issues ?? []).map(issue => [issue.symbol, issue]))
      // ETF/ETN codes are in the saved KRX ETP snapshots, not the stock listings.
      const funds = result.rankings.map(row => row.symbol).filter(symbol => typeof symbol === 'string' && !known.has(symbol))
      if (request.query.market === 'KR' && funds.length) {
        const products = await Promise.resolve(krxFor(request)?.savedProductNames?.(funds)).catch(() => null)
        for (const [symbol, product] of products ?? []) known.set(symbol, product)
      }
      // Symbols outside both KRX caches (new listings, warrants) take Toss's own stock-info name.
      const unknown = result.rankings.map(row => row.symbol).filter(symbol => typeof symbol === 'string' && !known.has(symbol))
      const extra = request.query.market === 'KR' && unknown.length && typeof toss?.stockNames === 'function'
        ? await toss.stockNames(unknown).catch(() => new Map()) : new Map()
      const named = symbol => known.get(symbol) ?? extra.get(symbol)
      return { source: 'Toss Securities Open API', ...result,
        rankings: result.rankings.map(row => ({ ...row, name: named(row.symbol)?.name ?? null, listedMarket: named(row.symbol)?.market ?? null })) }
    }))
    app.get('/api/v1/toss/calendar/:market', { config: owner, schema: { querystring: noQuery, params: { type: 'object', required: ['market'], properties: { market: { enum: ['KR', 'US'] } } } } },
      request => guard(() => toss.calendar(request.params.market)))
  }

  app.get('/api/v1/trends', {
    schema: { querystring: { type: 'object', additionalProperties: false, required: ['keyword'], properties: {
      keyword: { type: 'string', pattern: trendKeywordPattern }, period: { enum: Object.keys(trendPeriods), default: '1M' } } } },
  }, async (request, reply) => {
    if (!trends) return reply.code(503).send({ code: 'TRENDS_NOT_CONFIGURED' })
    return trends(request.query.keyword, request.query.period)
  })

  app.get('/api/v1/disclosures/us', {
    schema: { querystring: { type: 'object', additionalProperties: false, required: ['symbol'], properties: { symbol: usTickerSchema } } },
  }, async (request, reply) => {
    if (!sec) return reply.code(503).send({ code: 'SEC_NOT_CONFIGURED' })
    return sec.filings(request.query.symbol)
  })

  const usStockSchema = {
    querystring: noQuery,
    params: { type: 'object', required: ['symbol'], properties: { symbol: usTickerSchema } },
  }
  app.get('/api/v1/market/us/stocks/:symbol/history', { schema: usStockSchema }, async request =>
    memberUs ? memberUs.stock(request.params.symbol) : { status: 'unavailable', reason: 'provider-not-configured' })
  const limitUsRequests = memberUs && app.createRateLimit({
    max: 3, keyGenerator: request => 'us-collection:' + request.memberUser.id,
  })
  app.post('/api/v1/market/us/stocks/:symbol/requests', { schema: usStockSchema }, async (request, reply) => {
    if (!memberUs) return { status: 'unavailable', reason: 'provider-not-configured' }
    const limit = await limitUsRequests(request)
    if (limit.isExceeded) return reply.header('retry-after', Math.max(1, Math.ceil(limit.ttl / 1000)))
      .code(429).send({ code: 'US_COLLECTION_RATE_LIMITED' })
    return memberUs.request(request.params.symbol)
  })

  app.get('/api/v1/market/us/indices/:id/history', {
    schema: { querystring: noQuery, params: { type: 'object', required: ['id'],
      properties: { id: { enum: marketIndices.filter(index => index.market === 'US').map(index => index.id) } } } },
  }, async request => memberUs ? memberUs.indexAnalysis(marketIndices.find(index => index.id === request.params.id).symbol)
    : { status: 'unavailable', reason: 'provider-not-configured' })

  app.get('/api/v1/market/history', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        required: ['symbolId'],
        properties: {
          symbolId: { type: 'string', minLength: 1, maxLength: 32, pattern: '^[A-Za-z0-9_-]+$' },
          period: { type: 'string', enum: periods, default: '1M' },
        },
      },
    },
  }, async (request, reply) => {
    const { symbolId, period } = request.query
    const quote = marketIndices.find(item => item.id === symbolId)
    if (!quote) return reply.code(404).send({ error: 'Index not found' })

    if (quote.market === 'US' && memberUs) {
      return sendMarket(reply, `history:us:${symbolId}:${period}`, policies.history,
        () => memberUs.history(quote.symbol, period))
    }
    if (!provider?.history) return []
    return sendMarket(reply, `history:${symbolId}:${period}`, policies.history,
      signal => provider.history(quote, period, signal))
  })

  return app
}

export function registerKrxCollector(app, collector, intervalMs = 60_000) {
  const shutdown = new AbortController()
  let timer
  let pending
  const collect = () => {
    if (shutdown.signal.aborted || pending) return
    pending = Promise.resolve().then(() => collector.collect(shutdown.signal))
      .catch(() => app.log.warn('KRX collection failed'))
      .finally(() => { pending = undefined })
  }
  app.addHook('onReady', async () => {
    collect()
    timer = setInterval(collect, intervalMs)
    timer.unref()
  })
  app.addHook('preClose', async () => {
    clearInterval(timer)
    shutdown.abort()
    await pending
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const privateFred = process.env.FRED_PRIVATE_MODE === '1'
    if (!privateFred && process.env.DART_FINANCIAL_CACHE_VERIFY === '1') {
      if (process.env.FINANCE_STORAGE_SYNC === '1') {
        console.error('Verified DART cache mode requires financial storage sync to be disabled')
        throw new Error('Cannot start in verified DART cache mode')
      }
      // Probe from the live service context before starting collectors or serving health.
      await verifyDartFinancialCache(process.env.DART_FINANCIAL_CACHE_DIR || '')
    }
    const research = !privateFred && process.env.FINANCE_LOCAL_INDEX_RESEARCH === '1'
      ? await import('../research/market-data/provider.mjs') : null
    const krx = !privateFred && process.env.FINANCE_LOCAL_KRX === '1' ? createKrxProvider() : undefined
    const memberUs = privateFred ? undefined : configureMemberUsMarket()
    const sec = privateFred ? undefined : configureSec()
    const memberFred = privateFred ? undefined : configureMemberFred()
    const memberFredGroups = memberFred && configureMemberFredGroups()
    const providerHealth = createProviderHealth({ configured: {
      krx: process.env.FINANCE_MEMBER_KRX === '1' || Boolean(krx), yfinance: Boolean(memberUs),
      ecos: Boolean(process.env.ECOS_API_KEY?.trim()), dart: Boolean(process.env.DART_API_KEY?.trim()), 'kr-intraday': false,
      fred: Boolean(memberFred && process.env.FRED_API_KEY?.trim()), sec: Boolean(sec),
    }, stateFile: process.env.FINANCE_MEMBER_KRX === '1' ? join(memberKrxCacheDir(), 'provider-health.json') : undefined })
    const memberKrx = privateFred ? undefined : configureMemberKrx({ log: entry => {
      console.info(JSON.stringify(entry))
      providerHealth.krx(entry)
    } })
    if (krx && memberKrx) throw new Error('Local and member KRX modes are mutually exclusive')
    for (const entry of await memberKrx?.cachedCollection() ?? []) providerHealth.krx(entry)
    const app = await buildApp(privateFred ? {
      privateOnly: true,
      getEconomyIndicators: createFredProvider(),
      privateAccessToken: process.env.FINANCE_PRIVATE_API_TOKEN,
    } : {
      membership: createMembership(),
      financialStorageEnabled: process.env.FINANCE_STORAGE_SYNC === '1',
      issuerCoverage: await loadIssuerCoverage(process.env.FINANCE_ISSUER_COVERAGE_FILE),
      ociMonitorWeb: {
        username: process.env.OCI_MONITOR_WEB_USER,
        passwordHash: process.env.OCI_MONITOR_WEB_PASSWORD_HASH,
      },
      ociMonitorStatus: {
        token: process.env.OCI_MONITOR_READ_TOKEN,
        filename: process.env.OCI_MONITOR_STATUS_FILE,
        ownerUid: /^\d+$/.test(process.env.OCI_MONITOR_STATUS_OWNER_UID ?? '')
          ? Number(process.env.OCI_MONITOR_STATUS_OWNER_UID) : undefined,
      },
      providerHealth,
      memberFred, memberFredGroups,
      warmProviders: true,
      ...((process.env.DART_FINANCIAL_SAMPLE === '1' || process.env.FINANCE_STORAGE_SYNC === '1') && memberKrx && {
        dart: createDartProvider({ issueFor: (symbol, date) => memberKrx.cachedIssue(symbol, date), listIssues: () => memberKrx.listIssues(),
          financialCollectionEnabled: process.env.DART_FINANCIAL_SAMPLE === '1' }),
      }),
      localKrx: krx,
      memberKrx,
      memberUs,
      challengeSettleMs: 60_000,
      orderEveryMs: 30_000,
      valuationEveryMs: process.env.FINANCE_DAILY_VALUATION === '1' ? 30 * 60_000 : 0,
      autoTradeEnabled: process.env.AUTOTRADE_ENABLED === '1',
      autoTradeEveryMs: process.env.AUTOTRADE_ENABLED === '1' ? 10 * 60_000 : 0,
      discoveryFile: process.env.FINANCE_MEMBER_KRX === '1' ? join(memberKrxCacheDir(), 'discovery-v1.json') : undefined,
      usMasterFile: process.env.FINANCE_MEMBER_KRX === '1' ? join(memberKrxCacheDir(), 'toss-us-master-v1.json') : undefined,
      tossDiscoveryFiles: process.env.FINANCE_MEMBER_KRX === '1'
        ? { discovery: join(memberKrxCacheDir(), 'toss-us-discovery-v1.json'), signals: join(memberKrxCacheDir(), 'toss-us-signals-v1.json') } : undefined,
      // Opt-in (US_INTRADAY_QUOTES=1 or FINNHUB_API_KEY); without either the US screens keep the daily close.
      usIntraday: memberUs ? configureUsIntraday() : undefined,
      // Opt-in (CBOE_VIX_DAILY=1, off by default pending Cboe consent): admin-only VIX daily close, memory cache only.
      cboeVix: configureCboeVix(),
      sec,
      ...(privateFred ? {} : (() => { const toss = configureToss(); return { toss, tossStream: configureTossStream(toss) } })()),
      trends: configureTrends(),
      localIndexResearch: research || krx ? createIndexSnapshot(research?.createResearchProvider(), krx) : undefined,
    })
    const collector = memberKrx ?? krx
    if (collector) registerKrxCollector(app, collector)
    await app.listen({ host: '127.0.0.1', port: privateFred ? 3001 : 3000 })
    let stopping
    const shutdown = () => {
      stopping ??= app.close().catch(() => {
        app.log.error('Finance API shutdown failed')
        process.exitCode = 1
      })
    }
    process.once('SIGTERM', shutdown)
    process.once('SIGINT', shutdown)
  } catch {
    console.error('Finance API startup failed')
    process.exitCode = 1
  }
}
