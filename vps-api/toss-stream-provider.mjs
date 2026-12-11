// Toss Open API WebSocket manager (market data only: trade + orderbook channels).
// The personal:order / personal:conditional-order channels are never declared (read-only policy, no account access).
// One backend connection serves every browser; viewers only register interest through the owner-only HTTP route.

const URL_WS = 'wss://openapi-ws.tossinvest.com/ws/v1'
const MAX_TOPICS = 100            // official: 100 subscriptions per connection
const DECLARE_GAP_MS = 1000       // official limit is 5 declarations/second; stay well below
const PING_MS = 60_000
const STALE_MS = 150_000          // server closes after 180s idle; reconnect before that
const VIEW_TTL_MS = 20_000
const symbolPattern = /^[0-9A-Z]{1,12}$/

export function streamConfig(env = process.env) {
  return { enabled: env.TOSS_WEBSOCKET_ENABLED === '1' }
}

export function createTossStream({ provider, enabled = false, WebSocketImpl = globalThis.WebSocket, clock = Date.now,
  setTimer = setTimeout, clearTimer = clearTimeout, random = Math.random, url = URL_WS } = {}) {
  const views = new Map()          // viewerId -> { expires, focus:Set, watch:Set } ; key = "kr:005930" | "us:AAPL"
  const latest = new Map()         // key -> { trade, orderbook }
  const state = { phase: enabled ? 'idle' : 'not-enabled', socket: null, attempts: 0, connectedAt: null, lastFrameAt: null, lastError: null,
    reconnects: 0, resyncRequired: false, declared: [], rejected: [], timers: {}, token: null, lastDeclareAt: 0, wanted: '' }

  const publish = () => provider.setStreamStatus?.({ state: state.phase, phase: state.phase, viewers: views.size, subscriptions: state.declared.length, rejected: state.rejected.length,
    reconnects: state.reconnects, lastFrameAt: state.lastFrameAt ? new Date(state.lastFrameAt).toISOString() : null, lastError: state.lastError })
  // KRX codes are six characters starting with a digit and may contain letters anywhere after it (0184E0, 00104K);
  // US tickers never start with a digit.
  const marketOf = symbol => /^[0-9][0-9A-Z]{5}$/.test(symbol) ? 'kr' : 'us'
  const keyOf = symbol => `${marketOf(symbol)}:${symbol}`

  function prune() {
    const now = clock()
    for (const [id, view] of views) if (view.expires <= now) views.delete(id)
  }
  // Priority: focused (detail page) > watchlist; each symbol costs two topics (trade + orderbook for focus, trade only for watch).
  function wantedTopics() {
    prune()
    const topics = []
    const seen = new Set()
    const add = topic => { if (!seen.has(topic) && topics.length < MAX_TOPICS) { seen.add(topic); topics.push(topic) } }
    for (const view of views.values()) for (const key of view.focus) { add('trade:' + key); add('orderbook:' + key) }
    for (const view of views.values()) for (const key of view.watch) add('trade:' + key)
    return topics
  }
  const declaration = topics => {
    const groups = new Map()
    for (const topic of topics) { const [channel, market, code] = topic.split(':'); const type = `${channel}:${market}`; groups.set(type, [...(groups.get(type) ?? []), code]) }
    return [...groups].map(([type, codes]) => ({ type, codes }))
  }

  function clearTimers() { for (const key of Object.keys(state.timers)) { clearTimer(state.timers[key]); delete state.timers[key] } }
  function close(reason) {
    clearTimers()
    const socket = state.socket; state.socket = null
    try { socket?.close(1000, reason) } catch { /* ignore */ }
  }
  function scheduleReconnect(immediate = false) {
    if (state.timers.reconnect || !wantedTopics().length) { state.phase = wantedTopics().length ? state.phase : 'idle'; publish(); return }
    const delay = immediate ? 250 : Math.min(60_000, 1000 * 2 ** Math.min(state.attempts, 6)) * (0.75 + random() * 0.5)
    state.attempts++
    state.phase = 'reconnecting'; publish()
    state.timers.reconnect = setTimer(() => { delete state.timers.reconnect; connect() }, delay)
  }

  async function connect() {
    if (!enabled || state.socket || state.phase === 'connecting') return
    if (!wantedTopics().length) { state.phase = 'idle'; publish(); return }
    if (!WebSocketImpl) { state.phase = 'unsupported'; state.lastError = 'TOSS_WS_UNSUPPORTED_RUNTIME'; publish(); return }
    state.phase = 'connecting'; publish()
    let token
    try { token = await provider.accessToken() } catch (error) { state.lastError = error.code ?? 'TOSS_AUTH_FAILED'; state.phase = 'reconnecting'; state.socket = null; scheduleReconnect(); return }
    let socket
    try { socket = new WebSocketImpl(url, { headers: { Authorization: 'Bearer ' + token } }) } catch { state.lastError = 'TOSS_WS_CONNECT_FAILED'; scheduleReconnect(); return }
    state.socket = socket; state.token = token
    socket.onopen = () => {
      state.phase = 'connected'; state.connectedAt = clock(); state.lastFrameAt = clock()
      // After any reconnect, frames may have been lost: clients must re-read REST before trusting live data again.
      if (state.attempts > 0) { state.resyncRequired = true; state.reconnects++ }
      state.attempts = 0; state.lastError = null; state.declared = []
      declare(true); heartbeat(); publish()
    }
    socket.onmessage = event => onFrame(typeof event.data === 'string' ? event.data : '')
    socket.onerror = () => { state.lastError = 'TOSS_WS_ERROR' }
    socket.onclose = event => {
      if (state.socket !== socket) return
      state.socket = null; clearTimers()
      state.lastError = state.lastError ?? (event?.code ? 'TOSS_WS_CLOSED_' + event.code : 'TOSS_WS_CLOSED')
      // 401 / 403 handshake failures surface as a close without frames; token or IP problems are not retried tightly.
      scheduleReconnect(state.revoked); state.revoked = false
    }
  }

  function heartbeat() {
    clearTimer(state.timers.ping)
    state.timers.ping = setTimer(() => {
      if (!state.socket) return
      // Nobody is watching any more (leases expired): release the connection slot instead of idling on it.
      if (!wantedTopics().length) { state.phase = 'idle'; state.declared = []; state.wanted = ''; close('idle'); publish(); return }
      if (clock() - state.lastFrameAt > STALE_MS) { state.lastError = 'TOSS_WS_STALE'; try { state.socket.close() } catch { /* ignore */ } return }
      try { state.socket.send('PING') } catch { /* close handler reconnects */ }
      heartbeat()
    }, PING_MS)
  }

  // Declarations are full-replace; send only when the wanted set changed and never faster than DECLARE_GAP_MS.
  function declare(force = false) {
    if (state.phase !== 'connected' || !state.socket) return
    const topics = wantedTopics()
    const signature = topics.join('|')
    if (!force && signature === state.wanted) return
    const wait = state.lastDeclareAt + DECLARE_GAP_MS - clock()
    if (wait > 0) { if (!state.timers.declare) state.timers.declare = setTimer(() => { delete state.timers.declare; declare() }, wait); return }
    state.wanted = signature; state.lastDeclareAt = clock()
    try { state.socket.send(JSON.stringify([...declaration(topics), { id: 'sub-' + clock() }])) } catch { /* reconnect path */ }
  }

  function onFrame(raw) {
    state.lastFrameAt = clock()
    let frame
    try { frame = JSON.parse(raw) } catch { return }
    if (frame?.type === 'pong') return
    if (frame?.type === 'subscriptions') {
      state.declared = Array.isArray(frame.subscribed) ? frame.subscribed : []
      state.rejected = Array.isArray(frame.rejected) ? frame.rejected.map(item => ({ target: item.target, code: item.code })) : []
      publish(); return
    }
    if (frame?.type === 'error') {
      const code = frame.error?.code
      state.lastError = 'TOSS_WS_' + String(code ?? 'error').toUpperCase().replace(/[^A-Z0-9]/g, '_')
      if (code === 'auth-revoked') { state.revoked = true; state.token = null; provider.refreshToken?.().catch(() => {}) }
      if (code === 'server-shutdown') state.revoked = true
      publish(); return
    }
    if (frame?.type !== 'message' || typeof frame.topic !== 'string') return
    const [channel, market, code] = frame.topic.split(':')
    const key = `${market}:${code}`
    const entry = latest.get(key) ?? {}
    const data = frame.data ?? {}
    if (channel === 'trade') {
      const price = Number(data.price); const at = Date.parse(data.timestamp)
      if (!Number.isFinite(price) || !Number.isFinite(at)) return
      // Out-of-order frames are dropped; the newest timestamp wins. Volume is per-trade, never accumulated into a day total.
      if (entry.trade && at < entry.trade.at) return
      entry.trade = { price, volume: Number(data.volume) || null, at, observedAt: new Date(at).toISOString(), currency: data.currency ?? null, receivedAt: clock() }
    } else if (channel === 'orderbook') {
      const level = rows => (Array.isArray(rows) ? rows : []).slice(0, 10).map(row => ({ price: Number(row.price), volume: Number(row.volume) })).filter(row => Number.isFinite(row.price) && Number.isFinite(row.volume))
      entry.orderbook = { asks: level(data.asks), bids: level(data.bids), currency: data.currency ?? null, observedAt: data.timestamp ?? null, receivedAt: clock() }
    }
    latest.set(key, entry)
    if (latest.size > 400) latest.delete(latest.keys().next().value)
  }

  const api = {
    get enabled() { return enabled },
    // Register interest and read the latest live state in one call (the browser never talks to Toss).
    watch(viewerId, { focus = [], watch = [] } = {}) {
      const clean = list => new Set(list.map(String).map(item => item.toUpperCase()).filter(item => symbolPattern.test(item)).slice(0, 20).map(keyOf))
      views.set(String(viewerId), { expires: clock() + VIEW_TTL_MS, focus: clean(focus), watch: clean(watch) })
      if (!enabled) return
      if (!state.socket && state.phase !== 'connecting' && !state.timers.reconnect) connect()
      else declare()
    },
    read(symbols) {
      const now = clock()
      return symbols.map(String).map(item => item.toUpperCase()).filter(item => symbolPattern.test(item)).map(symbol => {
        const entry = latest.get(keyOf(symbol)) ?? {}
        const trade = entry.trade
        return { symbol, live: state.phase === 'connected',
          // `ageMs` lets the UI show "delayed" when the socket drops: the last price is never silently presented as live.
          trade: trade ? { price: trade.price, volume: trade.volume, observedAt: trade.observedAt, currency: trade.currency, ageMs: now - trade.receivedAt } : null,
          orderbook: entry.orderbook ? { ...entry.orderbook, receivedAt: undefined, ageMs: now - entry.orderbook.receivedAt } : null }
      })
    },
    status() { return { phase: state.phase, subscriptions: state.declared.length, rejected: state.rejected, viewers: views.size, reconnects: state.reconnects,
      resyncRequired: state.resyncRequired, lastFrameAt: state.lastFrameAt ? new Date(state.lastFrameAt).toISOString() : null, lastError: state.lastError } },
    acknowledgeResync() { state.resyncRequired = false },
    stop() { state.phase = enabled ? 'idle' : 'not-enabled'; state.attempts = 0; close('stop'); publish() },
  }
  publish()
  return api
}

export function configureTossStream(provider, env = process.env) {
  const { enabled } = streamConfig(env)
  return createTossStream({ provider, enabled: enabled && provider.enabled && provider.configured })
}
