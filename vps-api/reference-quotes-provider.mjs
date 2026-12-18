// Reference quotes outside the exchange data the app is built on: spot gold/silver, major crypto and off-hours
// reference prices of equity/index perpetuals. Display only: nothing here prices an order, a valuation or a signal.
// - Every group is off unless its env flag is set; a source whose terms were not readable is served to the owner only.
// - One upstream call per group per TTL, shared by every request. A failed call keeps the last good answer for
//   `staleMs` marked stale, then reports unavailable: a value is never invented or carried past that.
import { ProviderError } from './public-provider.mjs'

const maxBytes = 256 * 1024
const finite = value => typeof value === 'number' && Number.isFinite(value)
const positive = value => finite(value) && value > 0

async function readJson(fetchImpl, url, init, timeoutMs) {
  const response = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: 'application/json', 'user-agent': 'finance-dashboard', ...init?.headers } })
  if (!response.ok) throw new ProviderError(502, 'REFERENCE_UPSTREAM_' + response.status)
  const text = await response.text()
  if (text.length > maxBytes) throw new ProviderError(502, 'REFERENCE_RESPONSE_TOO_LARGE')
  try { return JSON.parse(text) } catch { throw new ProviderError(502, 'REFERENCE_INVALID_RESPONSE') }
}

/** gold-api.com: spot price per troy ounce in USD. Terms read 2026-12-18: commercial use permitted, no key, 6 requests/s. */
export const goldMetals = [{ symbol: 'XAU', name: '금' }, { symbol: 'XAG', name: '은' }]
async function loadGold(fetchImpl, timeoutMs) {
  const rows = await Promise.all(goldMetals.map(async metal => {
    const body = await readJson(fetchImpl, 'https://api.gold-api.com/price/' + metal.symbol, undefined, timeoutMs)
    const observed = Date.parse(body?.updatedAt ?? '')
    if (body?.symbol !== metal.symbol || (body.currency !== undefined && body.currency !== 'USD') || !positive(body.price) || !Number.isFinite(observed)) throw new ProviderError(502, 'REFERENCE_INVALID_RESPONSE')
    return { symbol: metal.symbol, name: metal.name, price: body.price, currency: 'USD', unit: 'troy-oz', observedAt: new Date(observed).toISOString() }
  }))
  return rows
}

/** Upbit KRW markets. Server-side only (a request carrying an Origin header is limited to 1 per 10 s). Terms text unread. */
export const upbitMarkets = [['KRW-BTC', '비트코인'], ['KRW-ETH', '이더리움'], ['KRW-XRP', '리플'], ['KRW-SOL', '솔라나'], ['KRW-DOGE', '도지코인']]
async function loadUpbit(fetchImpl, timeoutMs) {
  const body = await readJson(fetchImpl, 'https://api.upbit.com/v1/ticker?markets=' + upbitMarkets.map(([market]) => market).join(','), undefined, timeoutMs)
  if (!Array.isArray(body)) throw new ProviderError(502, 'REFERENCE_INVALID_RESPONSE')
  const rows = []
  for (const [market, name] of upbitMarkets) {
    const row = body.find(item => item?.market === market)
    if (!row || !positive(row.trade_price) || !finite(row.signed_change_rate) || !Number.isFinite(row.trade_timestamp)) continue
    rows.push({ symbol: market, name, price: row.trade_price, changePercent: row.signed_change_rate * 100, currency: 'KRW',
      observedAt: new Date(row.trade_timestamp).toISOString() })
  }
  if (!rows.length) throw new ProviderError(502, 'REFERENCE_INVALID_RESPONSE')
  return rows
}

/** Hyperliquid HIP-3 `xyz` dex: mark prices of equity/index perpetuals. Off-hours reference only. Terms page unreadable. */
export const hyperliquidCoins = [['xyz:XYZ100', '미국 대형 기술주 지수 (XYZ100)'], ['xyz:NVDA', '엔비디아'], ['xyz:TSLA', '테슬라']]
async function loadHyperliquid(fetchImpl, timeoutMs, clock) {
  const body = await readJson(fetchImpl, 'https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'metaAndAssetCtxs', dex: 'xyz' }) }, timeoutMs)
  const universe = body?.[0]?.universe, contexts = body?.[1]
  if (!Array.isArray(universe) || !Array.isArray(contexts) || universe.length !== contexts.length) throw new ProviderError(502, 'REFERENCE_INVALID_RESPONSE')
  const observedAt = new Date(clock()).toISOString()
  const rows = []
  for (const [coin, name] of hyperliquidCoins) {
    const index = universe.findIndex(item => item?.name === coin && item.isDelisted !== true)
    const price = index < 0 ? NaN : Number(contexts[index]?.markPx), previous = index < 0 ? NaN : Number(contexts[index]?.prevDayPx)
    if (!positive(price)) continue
    rows.push({ symbol: coin, name, price, changePercent: positive(previous) ? (price / previous - 1) * 100 : null, currency: 'USD', observedAt })
  }
  if (!rows.length) throw new ProviderError(502, 'REFERENCE_INVALID_RESPONSE')
  return rows
}

const groupDefinitions = {
  metals: { load: loadGold, flag: 'FINANCE_REFERENCE_METALS', ttlMs: 60_000, members: true, source: 'gold-api.com', label: '귀금속 현물' },
  crypto: { load: loadUpbit, flag: 'FINANCE_REFERENCE_CRYPTO', ttlMs: 30_000, members: false, source: 'Upbit', label: '가상자산' },
  offHours: { load: loadHyperliquid, flag: 'FINANCE_REFERENCE_OFFHOURS', ttlMs: 60_000, members: false, source: 'Hyperliquid', label: '장외 참고 시세' },
}

export function createReferenceQuotes({ fetchImpl = fetch, clock = Date.now, env = process.env, timeoutMs = 6000, staleMs = 10 * 60_000,
  failureBackoffMs = 30_000, log = () => {} } = {}) {
  const state = new Map(Object.keys(groupDefinitions).map(id => [id, { good: null, inflight: null, retryAt: 0 }]))
  const enabled = id => env[groupDefinitions[id].flag] === '1'

  function refresh(id) {
    const entry = state.get(id)
    entry.inflight ??= groupDefinitions[id].load(fetchImpl, timeoutMs, clock).then(rows => {
      entry.good = { rows, at: clock() }
      entry.retryAt = 0
    }, error => {
      // After a failure the upstream is left alone for a while instead of being retried by every request.
      entry.retryAt = clock() + failureBackoffMs
      log({ event: 'reference-quotes-failed', group: id, code: error?.code ?? 'ERROR' })
    }).finally(() => { entry.inflight = null })
    return entry.inflight
  }

  async function group(id) {
    const definition = groupDefinitions[id], entry = state.get(id), now = clock()
    const fresh = entry.good && now - entry.good.at < definition.ttlMs
    if (!fresh && now >= entry.retryAt) await refresh(id)
    const good = entry.good && clock() - entry.good.at < staleMs ? entry.good : null
    return { id, label: definition.label, source: definition.source, status: !good ? 'unavailable' : clock() - good.at < definition.ttlMs ? 'live' : 'stale',
      collectedAt: good ? new Date(good.at).toISOString() : null, rows: good?.rows ?? [] }
  }

  return {
    enabledGroups: () => Object.keys(groupDefinitions).filter(enabled),
    /** The groups this reader may see: members get the sources whose terms are confirmed, the owner gets every enabled one. */
    async read({ owner }) {
      const ids = Object.keys(groupDefinitions).filter(id => enabled(id) && (owner || groupDefinitions[id].members))
      return { asOf: new Date(clock()).toISOString(), groups: await Promise.all(ids.map(group)) }
    },
  }
}

export function registerReferenceQuotes(app, { membership, quotes }) {
  app.get('/api/v1/market/reference-quotes', { schema: { querystring: { type: 'object', additionalProperties: false } } },
    request => quotes.read({ owner: Boolean(membership?.isAdmin?.(request.memberUser?.id)) }))
}
