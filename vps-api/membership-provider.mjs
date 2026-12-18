import { ProviderError } from './public-provider.mjs'

export const memberStatuses = ['pending', 'approved', 'rejected', 'suspended']
export const uuidPattern = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
const uuid = new RegExp(uuidPattern)
const columns = 'user_id,email,status,created_at,reviewed_at,reviewed_by'
const pageSize = 25

// null (no row) means the member has not answered.
function consentAnswer(row) {
  if (row === null) return { granted: null, revision: 0 }
  if (typeof row?.granted !== 'boolean' || !Number.isSafeInteger(row.revision)) throw new ProviderError(503, 'CONSENT_UNAVAILABLE')
  return { granted: row.granted, revision: row.revision, policyVersion: row.policyVersion, consentAt: row.consentAt, updatedAt: row.updatedAt }
}

export function createMembership({
  url = process.env.SUPABASE_URL,
  publicKey = process.env.SUPABASE_PUBLISHABLE_KEY,
  secretKey = process.env.SUPABASE_SECRET_KEY,
  adminId = process.env.FINANCE_ADMIN_USER_ID,
  fetchImpl = fetch,
} = {}) {
  const origin = new URL(url ?? 'https://invalid.invalid')
  if (!url || origin.protocol !== 'https:' || origin.username || origin.password ||
    origin.pathname !== '/' || origin.search || origin.hash || !publicKey?.startsWith('sb_publishable_') ||
    !secretKey?.startsWith('sb_secret_') || !uuid.test(adminId ?? '')) {
    throw new Error('Invalid Supabase membership configuration')
  }
  adminId = adminId.toLowerCase()

  async function send(path, options) {
    const response = await fetchImpl(new URL(path, origin), {
      ...options, signal: AbortSignal.timeout(5000), redirect: 'error', cache: 'no-store',
    }).catch(() => { throw new ProviderError(503, 'MEMBERSHIP_UNAVAILABLE') })
    if (path === '/auth/v1/user' && [400, 401, 403].includes(response.status)) return null
    if (!response.ok) throw new ProviderError(503, 'MEMBERSHIP_UNAVAILABLE')
    if (response.status === 204 || options.headers?.Prefer?.includes('return=minimal')) return null
    return response.json().catch(() => { throw new ProviderError(503, 'MEMBERSHIP_UNAVAILABLE') })
  }

  function rest(resource, query, { method = 'GET', body, prefer, failureCode } = {}) {
    return send('/rest/v1/' + resource + '?' + new URLSearchParams(query), {
      method,
      headers: {
        apikey: secretKey,
        ...(body && { 'Content-Type': 'application/json' }),
        ...(prefer && { Prefer: prefer }),
      },
      ...(body && { body: JSON.stringify(body) }),
    }).catch(error => {
      if (failureCode) throw new ProviderError(503, failureCode)
      throw error
    })
  }

  const table = (query, options) => rest('finance_members', query, options)

  // Concurrent identical checks share ONE upstream call that is already running (a page load sends several API requests at
  // once). Nothing is kept after it finishes, so every later request is checked against Supabase again.
  const verifying = new Map()
  const reading = new Map()
  function shared(map, key, work) {
    const running = map.get(key)
    if (running) return running
    const started = work().finally(() => { if (map.get(key) === started) map.delete(key) })
    map.set(key, started)
    return started
  }

  function verify(token) { return shared(verifying, token, () => verifyToken(token)) }

  // Structural check of the (unverified) token claims. It rejects out-of-scope tokens only; Supabase verifies the signature.
  function readClaims(token) {
    let claims
    try { claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) }
    catch { return null }
    const audiences = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud]
    if (claims?.iss !== origin.origin + '/auth/v1' || !audiences.includes('authenticated') ||
      claims.role !== 'authenticated' || !Number.isSafeInteger(claims.exp) ||
      claims.exp <= Math.floor(Date.now() / 1000) || typeof claims.sub !== 'string' || !uuid.test(claims.sub)) return null
    return claims
  }
  // The id the token CLAIMS. It is only a hint for starting the member lookup early (in parallel with the token check);
  // the lookup result is used only if the verified user is exactly this id.
  const claimedSubject = token => readClaims(token)?.sub.toLowerCase() ?? null

  async function verifyToken(token) {
    const claims = readClaims(token)
    if (!claims) return null
    // The decoded claims only reject out-of-scope tokens. Supabase verifies the signature.

    const user = await send('/auth/v1/user', {
      headers: { apikey: publicKey, Authorization: 'Bearer ' + token },
    })
    if (!user || user.id !== claims.sub || !uuid.test(user.id) || user.is_anonymous || !user.email_confirmed_at ||
      typeof user.email !== 'string' || !user.email || user.app_metadata?.provider !== 'google') return null
    return { id: user.id.toLowerCase(), email: user.email }
  }

  function read(id) { return shared(reading, id, () => readMember(id)) }

  async function readMember(id) {
    const rows = await table({ select: columns, user_id: 'eq.' + id, limit: '1' })
    if (!Array.isArray(rows) || rows.some(row => row.user_id !== id || !memberStatuses.includes(row.status))) {
      throw new ProviderError(503, 'MEMBERSHIP_UNAVAILABLE')
    }
    return rows[0]
  }

  return {
    verify,
    claimedSubject,
    stageFundamentals(payload) {
      return rest('rpc/finance_stage_fundamentals', {}, {
        method: 'POST', body: { payload }, failureCode: 'FINANCIAL_STORAGE_UNAVAILABLE',
      })
    },
    async watchlist(id) {
      const items = await rest('rpc/finance_read_watchlist', {}, {
        method: 'POST', body: { member_id: id },
      })
      if (!Array.isArray(items)) throw new ProviderError(503, 'MEMBERSHIP_UNAVAILABLE')
      return items
    },
    async addFavorites(id, items) {
      await rest('finance_member_watchlist', { on_conflict: 'user_id,market,symbol' }, {
        method: 'POST', body: items.map(({ market, exchange, symbol }) => ({ user_id: id, market, exchange, symbol })),
        prefer: 'resolution=ignore-duplicates,return=minimal',
      })
    },
    async deleteFavorite(id, { market, exchange, symbol }) {
      await rest('finance_member_watchlist', {
        user_id: 'eq.' + id, market: 'eq.' + market, exchange: 'eq.' + exchange, symbol: 'eq.' + symbol,
      }, { method: 'DELETE', prefer: 'return=minimal' })
    },
    // Portfolio ledgers (accounts, trades, virtual top-ups). A missing table or function reads as "unavailable",
    // never as an empty account.
    portfolio(operation, args) {
      return rest('rpc/finance_portfolio_' + operation, {}, { method: 'POST', body: args, failureCode: 'PORTFOLIO_UNAVAILABLE' })
    },
    // Investment challenge ledgers. As with the portfolio, a missing table or function reads as "unavailable".
    challenge(operation, args) {
      return rest('rpc/finance_challenge_' + operation, {}, { method: 'POST', body: args, failureCode: 'CHALLENGE_UNAVAILABLE' })
    },
    // Simulated limit orders. A missing table or function reads as "unavailable", never as "no orders".
    orders(operation, args) {
      return rest('rpc/finance_order_' + operation, {}, { method: 'POST', body: args, failureCode: 'ORDERS_UNAVAILABLE' })
    },
    // Paper auto-trading accounts, orders and valuations. A missing table or function reads as "unavailable", never as "no accounts".
    autotrade(operation, args) {
      return rest('rpc/finance_auto_' + operation, {}, { method: 'POST', body: args, failureCode: 'AUTOTRADE_UNAVAILABLE' })
    },
    // Daily account valuations. A missing table or function reads as "unavailable", never as an account without history.
    valuation(operation, args) {
      return rest('rpc/finance_valuation_' + operation, {}, { method: 'POST', body: args, failureCode: 'VALUATIONS_UNAVAILABLE' })
    },
    // Investment journal. A missing table or function reads as "unavailable", never as an empty journal.
    journal(operation, args) {
      return rest('rpc/finance_journal_' + operation, {}, { method: 'POST', body: args, failureCode: 'JOURNAL_UNAVAILABLE' })
    },
    // Usage-statistics consent. The id is always the verified requester's; a missing table or function reads as
    // "unavailable", never as "not answered", so nothing is collected and nobody is asked again by mistake.
    async analyticsConsent(id) {
      return consentAnswer(await rest('rpc/finance_read_analytics_consent', {}, {
        method: 'POST', body: { member_id: id }, failureCode: 'CONSENT_UNAVAILABLE',
      }))
    },
    async saveAnalyticsConsent(id, granted, policyVersion, revision) {
      const row = await rest('rpc/finance_write_analytics_consent', {}, {
        method: 'POST', body: { member_id: id, granted, version: policyVersion, expected: revision }, failureCode: 'CONSENT_UNAVAILABLE',
      })
      // An agreement based on an older answer is refused; the screen reads the stored one again.
      if (row === null) throw new ProviderError(409, 'CONSENT_CONFLICT')
      const saved = consentAnswer(row)
      if (saved.granted !== granted) throw new ProviderError(503, 'CONSENT_UNAVAILABLE')
      return saved
    },
    read,
    isAdmin: id => id === adminId,
    async register(user) {
      const member = await read(user.id)
      if (member) return member
      await table({ on_conflict: 'user_id' }, {
        method: 'POST', body: { user_id: user.id, email: user.email },
        prefer: 'resolution=ignore-duplicates,return=minimal',
      })
      const registered = await read(user.id)
      if (!registered) throw new ProviderError(503, 'MEMBERSHIP_UNAVAILABLE')
      return registered
    },
    async list(page, { status, email } = {}) {
      const rows = await table({ select: columns, order: 'created_at.desc,user_id.asc',
        limit: String(pageSize + 1), offset: String((page - 1) * pageSize),
        ...(status && { status: 'eq.' + status }), ...(email && { email: 'eq.' + email }),
      })
      if (!Array.isArray(rows)) throw new ProviderError(503, 'MEMBERSHIP_UNAVAILABLE')
      return { members: rows.slice(0, pageSize), more: rows.length > pageSize }
    },
    async update(id, status, expectedStatus, reviewer) {
      const rows = await table({ user_id: 'eq.' + id, status: 'eq.' + expectedStatus, select: columns }, {
        method: 'PATCH', body: { status, reviewed_by: reviewer, reviewed_at: new Date().toISOString() },
        prefer: 'return=representation',
      })
      if (!Array.isArray(rows)) throw new ProviderError(503, 'MEMBERSHIP_UNAVAILABLE')
      reading.delete(id) // a lookup that started before this change must not answer requests that come after it
      return rows[0]
    },
  }
}
