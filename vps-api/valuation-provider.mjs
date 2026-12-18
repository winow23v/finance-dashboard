// Daily valuation of member accounts, on the server, independent of any browser being open.
//
// Valuation day D (a weekday, KST calendar) is the state of an account after both markets of that day have closed: the
// KRX close of the last Korean session on or before D and the close of the last US session on or before D (which ends
// about 06:00 KST on D+1). D can therefore be valued from D+1 08:00 KST. Only collected closing prices are used; while
// one is missing the day stays pending and is retried. Real, practice and challenge accounts are valued separately.
import { createHash } from 'node:crypto'
import { ProviderError } from './public-provider.mjs'
import { uuidPattern } from './membership-provider.mjs'
import { rateForDate } from './portfolio-provider.mjs'

const hourMs = 3_600_000
const dayMs = 24 * hourMs
const kstMs = 9 * hourMs
const isoDay = time => new Date(time).toISOString().slice(0, 10)
const weekday = date => ![0, 6].includes(new Date(date + 'T00:00:00Z').getUTCDay())
const round2 = value => Math.round(value * 100) / 100
const round8 = value => Math.round(value * 1e8) / 1e8
const retryDays = 14
const perAccountCap = 60
const perRunCap = 400

/** The newest day whose US session has closed and been collected: D is open for valuation from D+1 08:00 KST. */
export function latestValuationDay(now) {
  let date = isoDay(now + kstMs - 8 * hourMs - dayMs)
  while (!weekday(date)) date = isoDay(Date.parse(date) - dayMs)
  return date
}

// A challenge trade has an instant instead of a date. It belongs to the valuation day whose closes follow it: up to
// 07:00 KST is still the previous day (the US session of that day is running until then).
const challengeDay = instant => isoDay(Date.parse(instant) + kstMs - 7 * hourMs)

const entryDay = (target, trade) => target.kind === 'challenge' ? challengeDay(trade.executedAt) : trade.date

// Fingerprint of the ledger as of any day, from one pass over it: a chain of digests over the entries in day order.
// Checking every stored day of an account must not replay the whole ledger once per day.
function fingerprints(target) {
  const challenge = target.kind === 'challenge'
  const chain = (rows, dayOf, fields) => {
    let digest = ''
    return rows.map(row => [dayOf(row), row]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([day, row]) => {
      digest = createHash('sha256').update(digest + JSON.stringify(fields(row))).digest('hex')
      return { day, digest }
    })
  }
  const trades = chain(target.trades, trade => entryDay(target, trade), t => [t.market, t.exchange, t.symbol, t.side,
    challenge ? t.executedAt : t.date, Number(t.quantity), challenge ? Number(t.amountKrw) : Number(t.price),
    Number(t.fee ?? 0), Number(t.tax ?? 0), t.fxRate == null ? null : Number(t.fxRate)])
  const cash = challenge ? [] : chain(target.cash, entry => entry.date, c => [c.date, Number(c.amount)])
  const upTo = (links, date) => {
    let low = 0, high = links.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (links[middle].day <= date) low = middle + 1
      else high = middle
    }
    return low ? links[low - 1].digest : ''
  }
  return date => createHash('sha256').update(JSON.stringify([target.kind, challenge ? Number(target.principal) : null,
    upTo(trades, date), upTo(cash, date)])).digest('hex')
}

/** Holdings, cash, external flows and realized result from the ledger entries in force at the end of day `date`. */
export function ledgerAt(target, date) {
  const challenge = target.kind === 'challenge'
  const trades = target.trades.filter(trade => entryDay(target, trade) <= date)
  const cashRows = challenge ? [] : target.cash.filter(entry => entry.date <= date)
  const hash = fingerprints(target)(date)

  const lots = new Map()
  let realized = 0, traded = 0, inconsistent = false, rateMissing = false
  for (const trade of trades) {
    const quantity = Number(trade.quantity)
    let amount
    if (challenge) amount = Number(trade.amountKrw)
    else {
      const charges = Number(trade.fee ?? 0) + Number(trade.tax ?? 0)
      const local = quantity * Number(trade.price) + (trade.side === 'buy' ? charges : -charges)
      const rate = trade.market === 'US' ? Number(trade.fxRate) : 1
      if (!(rate > 0)) rateMissing = true
      amount = local * (rate > 0 ? rate : 0)
    }
    const key = [trade.market, trade.exchange, trade.symbol].join('|')
    const lot = lots.get(key) ?? { market: trade.market, symbol: trade.symbol, quantity: 0, costKrw: 0 }
    if (trade.side === 'buy') {
      lot.quantity = round8(lot.quantity + quantity)
      lot.costKrw += amount
      traded += amount
    } else {
      if (quantity > lot.quantity + 1e-9) { inconsistent = true; continue }
      const cost = lot.costKrw * quantity / lot.quantity
      realized += amount - cost
      lot.costKrw -= cost
      lot.quantity = round8(lot.quantity - quantity)
      traded -= amount
    }
    lots.set(key, lot)
  }
  const deposits = challenge ? Number(target.principal) : cashRows.reduce((sum, entry) => sum + Number(entry.amount), 0)
  const real = target.kind === 'real'
  return { hash, inconsistent, rateMissing,
    holdings: [...lots.values()].filter(lot => lot.quantity > 0),
    realized,
    // The real account has no cash ledger: what is bought is money coming in, what is sold is money going out.
    cash: real ? null : deposits - traded,
    netFlow: real ? traded : deposits }
}

/** One valuation row. `prices` answers per market: { status, prices: Map(symbol -> { close, date }) }. */
export function valueDay(ledger, date, { kr, us, fx }) {
  const row = { date, hash: ledger.hash, status: 'complete', reason: null, total: null, stockValue: null,
    cash: ledger.cash === null ? null : round2(ledger.cash), netFlow: null, realized: null, unrealized: null, fxRate: null, fxDate: null, prices: [] }
  const held = market => ledger.holdings.some(lot => lot.market === market)
  if (ledger.inconsistent) return { ...row, status: 'partial', reason: 'LEDGER_INCONSISTENT' }
  if (ledger.rateMissing) return { ...row, status: 'partial', reason: 'FX_NOT_RECORDED' }
  row.netFlow = round2(ledger.netFlow)
  row.realized = round2(ledger.realized)
  if (held('KR') && kr?.status !== 'ready') return { ...row, status: 'pending', reason: 'KR_CLOSE_PENDING' }
  if (held('US') && us?.status !== 'ready') return { ...row, status: 'pending', reason: 'US_CLOSE_PENDING' }
  if (held('US')) {
    if (!fx) return { ...row, status: 'pending', reason: 'FX_PENDING' }
    row.fxRate = fx.fxRate
    row.fxDate = fx.fxDate
  }
  let stock = 0, cost = 0, missing = 0
  for (const lot of ledger.holdings) {
    const price = (lot.market === 'KR' ? kr : us).prices.get(lot.symbol)
    if (!price || !(price.close > 0)) { missing++; continue }
    stock += lot.quantity * price.close * (lot.market === 'US' ? fx.fxRate : 1)
    cost += lot.costKrw
    row.prices.push({ market: lot.market, symbol: lot.symbol, quantity: lot.quantity, close: price.close, date: price.date,
      source: price.source ?? (lot.market === 'KR' ? 'KRX OPEN API' : 'Yahoo Finance via yfinance') })
  }
  if (missing) return { ...row, status: 'partial', reason: 'PRICE_UNAVAILABLE' }
  row.stockValue = round2(stock)
  row.unrealized = round2(stock - cost)
  row.total = round2(stock + (ledger.cash ?? 0))
  return row
}

/**
 * The days of one account to calculate now. A new account starts at the newest day: nothing is created for the time
 * before recording began. After that: days not stored yet or not complete within the retry window, plus any stored day,
 * however old, whose ledger fingerprint no longer matches.
 */
export function daysToValue(target, latest) {
  let last = latest
  if (target.kind === 'challenge') {
    const end = isoDay(Date.parse(target.endsAt) + kstMs - 7 * hourMs)
    if (end < last) last = end
    while (!weekday(last)) last = isoDay(Date.parse(last) - dayMs)
    if (last < challengeDay(target.startedAt)) return []
  }
  const saved = new Map(target.saved.map(row => [row.date, row]))
  const first = target.saved[0]?.date ?? last
  const days = []
  const hashAt = fingerprints(target)
  for (const row of target.saved) {
    if (row.date <= last && hashAt(row.date) !== row.hash) days.push(row.date)
  }
  const windowStart = [first, isoDay(Date.parse(last) - retryDays * dayMs)].sort().at(-1)
  for (let date = windowStart; date <= last; date = isoDay(Date.parse(date) + dayMs)) {
    if (!weekday(date) || days.includes(date)) continue
    if (saved.get(date)?.status !== 'complete') days.push(date)
  }
  return days.sort().slice(-perAccountCap)
}

/**
 * Owner accounts only: a held US symbol the shared collection has no bar for is priced from the owner's Toss daily history.
 * The close must be the final raw close of exactly the valuation session; anything else leaves the symbol unpriced.
 */
async function withOwnerCloses(us, symbols, ownerClose) {
  if (us?.status !== 'ready' || !us.session) return us
  const missing = symbols.filter(symbol => !us.prices.has(symbol))
  if (!missing.length) return us
  const prices = new Map(us.prices)
  for (const symbol of missing) {
    const close = await Promise.resolve().then(() => ownerClose(symbol, us.session)).catch(() => null)
    if (close > 0) prices.set(symbol, { close, date: us.session, source: 'Toss Securities Open API' })
  }
  return { ...us, prices }
}

export function createValuationJob({ membership, krx, memberUs, rateHistory, ownerClose, clock = Date.now, log = () => {} }) {
  let running
  // Where the next run starts. A run that uses up its budget continues after the last account it reached, so accounts
  // whose days stay unresolved cannot keep the later ones from ever being valued.
  let resume = null
  async function run() {
    const latest = latestValuationDay(clock())
    const summary = { event: 'valuation-run', day: latest, accounts: 0, evaluated: 0, saved: 0, pending: 0, conflicts: 0, failed: 0 }
    let history
    let after = resume
    resume = null
    pages: for (;;) {
      const targets = await membership.valuation('targets', { after_id: after, page_size: 50 })
      if (!Array.isArray(targets)) throw new ProviderError(503, 'VALUATIONS_UNAVAILABLE')
      for (const target of targets) {
        summary.accounts++
        try {
          const entries = []
          const saved = new Map(target.saved.map(row => [row.date, row]))
          for (const date of daysToValue(target, latest)) {
            if (summary.evaluated >= perRunCap) break
            summary.evaluated++
            const ledger = ledgerAt(target, date)
            const symbols = market => ledger.holdings.filter(lot => lot.market === market).map(lot => lot.symbol)
            const kr = symbols('KR').length ? await krx?.closesOn(date, symbols('KR')) : null
            let us = symbols('US').length ? await memberUs?.closesOn(date, symbols('US')) : null
            if (us && ownerClose && membership.isAdmin?.(target.userId)) us = await withOwnerCloses(us, symbols('US'), ownerClose)
            let fx = null
            if (symbols('US').length) {
              history ??= await Promise.resolve().then(rateHistory).catch(() => false)
              fx = history ? rateForDate(history, date) : null
            }
            const row = valueDay(ledger, date, { kr, us, fx })
            if (row.status !== 'complete') summary.pending++
            const before = saved.get(date)
            // Nothing new to say about a day that is still waiting for the same reason.
            if (before && before.hash === row.hash && before.status === row.status && before.reason === row.reason && row.status !== 'complete') continue
            entries.push(row)
          }
          if (!entries.length) {
            if (summary.evaluated >= perRunCap) { resume = target.accountId; break pages }
            continue
          }
          const result = await membership.valuation('save', { member_id: target.userId, kind: target.kind, target: target.accountId,
            expected: target.revision, entries })
          if (result?.error === 'REVISION_CONFLICT' || result?.error === 'ACCOUNT_NOT_FOUND') summary.conflicts++
          else if (Number.isSafeInteger(result?.saved)) summary.saved += result.saved
          else summary.failed++
        } catch {
          summary.failed++
        }
        if (summary.evaluated >= perRunCap) { resume = target.accountId; break pages }
      }
      if (targets.length < 50) break
      after = targets.at(-1).accountId
    }
    return summary
  }
  return {
    run() {
      running ??= run().then(summary => { log(summary); return summary }, error => {
        log({ event: 'valuation-run', error: error?.code ?? 'VALUATION_FAILED' })
        return null
      }).finally(() => { running = undefined })
      return running
    },
  }
}

export function registerValuations(app, { membership, job, everyMs = 0 }) {
  app.get('/api/v1/performance/valuations', {
    schema: { querystring: {
      type: 'object', additionalProperties: false, required: ['kind'],
      properties: { kind: { enum: ['real', 'paper', 'challenge'] }, id: { type: 'string', pattern: uuidPattern } },
    } },
  }, async (request, reply) => {
    const { kind, id } = request.query
    if ((kind === 'challenge') !== Boolean(id)) return reply.code(400).send({ code: 'INVALID_ACCOUNT' })
    const result = await membership.valuation('read', { member_id: request.memberUser.id, kind, target: id ?? null })
    if (result?.error === 'ACCOUNT_NOT_FOUND') return reply.code(404).send({ code: 'ACCOUNT_NOT_FOUND' })
    if (!Array.isArray(result?.rows)) throw new ProviderError(503, 'VALUATIONS_UNAVAILABLE')
    return { rows: result.rows }
  })

  if (!job || !(everyMs > 0)) return
  let first, timer
  app.addHook('onReady', async () => {
    first = setTimeout(() => void job.run(), 90_000)
    timer = setInterval(() => void job.run(), everyMs)
    first.unref()
    timer.unref()
  })
  app.addHook('preClose', async () => { clearTimeout(first); clearInterval(timer) })
}
