import { spawn } from 'node:child_process'
import { get as httpsGet } from 'node:https'
import { constants } from 'node:fs'
import { link, mkdir, open, readFile, rename, unlink, writeFile, readdir, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { isDay, isTransientNetworkError, providerClient, ProviderError } from './public-provider.mjs'
import { createKrxCalendar, krxCollectionSession, day, dayMs, koreanOffset, weekend } from './krx-calendar-provider.mjs'

const source = 'KRX OPEN API'
const endpoint = {
  KOSPI: { index: 'idx/kospi_dd_trd', trades: 'sto/stk_bydd_trd', listings: 'sto/stk_isu_base_info', name: '코스피' },
  KOSDAQ: { index: 'idx/kosdaq_dd_trd', trades: 'sto/ksq_bydd_trd', listings: 'sto/ksq_isu_base_info', name: '코스닥' },
}
// ETF/ETN daily trades (one request per product per trading date, every listed product). They are kept apart from
// `markets`: market overview, issuer lists (DART), listings catalogs and history backfill iterate KOSPI/KOSDAQ only.
const etpEndpoint = { ETF: 'etp/etf_bydd_trd', ETN: 'etp/etn_bydd_trd' }
export const krxProducts = Object.freeze(Object.keys(etpEndpoint))
const etpPaths = new Set(Object.values(etpEndpoint))
const etpProduct = path => Object.keys(etpEndpoint).find(product => etpEndpoint[product] === path)
// ETP paths go last so a failure there never delays the stock and index collection of the same slot.
const services = [...Object.values(endpoint).flatMap(({ index, trades, listings }) => [index, trades, listings]), ...etpPaths]
export const krxCollectionEndpoints = Object.freeze([...services])
const minutes = [16 * 60 + 30, 17 * 60 + 30, 19 * 60]
const isoDay = value => typeof value === 'string' ? value.replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3') : ''
const codePattern = /^[0-9A-Z]{6}$/
const nameText = value => typeof value === 'string' ? value.trim() : ''
export const normalizeKrxSymbol = value => {
  const code = nameText(value).toUpperCase()
  return /^\d{1,6}$/.test(code) ? code.padStart(6, '0') : codePattern.test(code) ? code : null
}

export function fetchKrx(url, { headers, signal, ca }, timings) {
  return new Promise((resolve, reject) => {
    let start = performance.now()
    const mark = stage => {
      const now = performance.now()
      timings[stage] = Math.round(now - start)
      start = now
    }
    // A dedicated connection makes DNS, TCP and TLS individually observable.
    const request = httpsGet(url, { agent: false, ca, headers: { ...headers, 'Accept-Encoding': 'identity' }, signal }, response => {
      mark('headersMs')
      timings.socketReused = request.reusedSocket
      resolve({ status: response.statusCode, ok: response.statusCode >= 200 && response.statusCode < 300,
        headers: new Headers(response.headers), body: Readable.toWeb(response) })
    })
    request.once('socket', socket => {
      socket.once('lookup', error => { if (!error) mark('dnsMs') })
      socket.once('connect', () => mark('connectMs'))
      socket.once('secureConnect', () => mark('tlsMs'))
    })
    request.once('error', reject)
  })
}
const historyDays = 780
const historySessions = 500
const firstOfficialDate = '2010-01-04'
const markets = Object.keys(endpoint)
const backfillStopCodes = new Set(['PROVIDER_RATE_LIMITED', 'KRX_BACKFILL_BUDGET', 'KRX_AUTH_REJECTED',
  'KRX_ACCESS_DENIED', 'KRX_HISTORY_CACHE_FAILED'])
const requestLimit = 300
// The KOSPI index endpoint timed out at 10s on all three attempts in production; allow it what trades get.
const defaultTimeouts = { index: 30_000, trades: 30_000, listings: 20_000 }

function requestKind(path) {
  return path.endsWith('_bydd_trd') ? 'trades' : path.endsWith('_base_info') ? 'listings' : 'index'
}
const recoveryLookback = 10
// ETF/ETN history backfill: one batch request per product and trading day, at most etpDailyRequests a rolling day,
// and never below etpReserve requests left in the shared 300/24h ledger, which stays for the scheduled collection.
const etpTargetSessions = 400
const etpDailyRequests = 100
const etpReserve = 60
const etpPauseMs = 6 * 3_600_000
const recoveryLimit = 4
const retryableHttp = new Set([408, 500, 502, 503, 504])

function * tradingCandidates(date, closed = weekend) {
  for (let offset = 0; offset < historyDays; offset++) {
    const candidate = day(Date.parse(date) - offset * dayMs)
    if (candidate < firstOfficialDate) break
    if (!closed(candidate)) yield candidate
  }
}

function toBar(row) {
  if (![row.open, row.high, row.low, row.price, row.volume].every(Number.isFinite)
    || row.low <= 0 || row.low > Math.min(row.open, row.price)
    || row.high < Math.max(row.open, row.price) || row.volume <= 0) return null
  return [row.symbol, row.open, row.high, row.low, row.price, row.volume]
}

function session(time) {
  const local = time + koreanOffset
  const today = day(local)
  const nowMinutes = Math.floor((local % dayMs) / 60_000)
  const slot = minutes.findLastIndex(minute => nowMinutes >= minute)
  if (!weekend(today) && slot !== -1) return { date: today, slot, weekend: false, beforeClose: false }
  let prior = Date.parse(today) - dayMs
  while (weekend(prior)) prior -= dayMs
  const overnightSlot = prior === Date.parse(today) - dayMs && nowMinutes >= 6 * 60
  return { date: day(prior), slot: overnightSlot ? minutes.length : minutes.length - 1,
    weekend: weekend(today), beforeClose: !weekend(today) }
}

function value(raw) {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) return null
  const number = Number(text.replaceAll(',', ''))
  return Number.isFinite(number) && Math.abs(number) <= Number.MAX_SAFE_INTEGER ? number : null
}

function nonnegativeInteger(raw) {
  if (typeof raw !== 'string' || !/^\+?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw.trim())) return null
  const number = value(raw)
  return validTradeValue(number) ? number : null
}

function validTradeValue(number) {
  return Number.isSafeInteger(number) && number >= 0
}

function tradeValues({ turnover, marketCap, listedShares }) {
  return {
    turnover: validTradeValue(turnover) ? turnover : null,
    marketCap: validTradeValue(marketCap) ? marketCap : null,
    listedShares: validTradeValue(listedShares) ? listedShares : null,
  }
}

function observation(row, date, index) {
  if (isoDay(row?.BAS_DD) !== date) return null
  const price = value(index ? row.CLSPRC_IDX : row.TDD_CLSPRC)
  const volume = index ? value(row.ACC_TRDVOL) : nonnegativeInteger(row.ACC_TRDVOL)
  if ((price === null || price <= 0) && (index || volume !== 0)) return null
  return {
    price, change: value(index ? row.CMPPREVDD_IDX : row.CMPPREVDD_PRC), changePercent: value(row.FLUC_RT),
    open: value(index ? row.OPNPRC_IDX : row.TDD_OPNPRC), high: value(index ? row.HGPRC_IDX : row.TDD_HGPRC),
    low: value(index ? row.LWPRC_IDX : row.TDD_LWPRC), volume,
    turnover: nonnegativeInteger(row.ACC_TRDVAL), marketCap: nonnegativeInteger(row.MKTCAP),
    ...(index ? {} : { listedShares: nonnegativeInteger(row.LIST_SHRS) }),
    tradingDate: date, observedAt: date, source,
  }
}

function unique(rows) {
  const byCode = new Map()
  for (const row of rows) byCode.set(row.symbol, byCode.has(row.symbol) ? null : row)
  return [...byCode.values()].filter(Boolean)
}

function listingDisplayName(symbol, listing, tradeName) {
  return nameText(listing?.name) || nameText(tradeName) || symbol
}

function tradeNameMatches(listing, trade) {
  const name = nameText(trade.name).normalize('NFC')
  return Boolean(name) && name !== trade.symbol &&
    [listing.name, listing.fullName].some(value => nameText(value).normalize('NFC') === name)
}

function matchesTrade(listing, trade, catalogDate, tradeDate) {
  return Boolean(listing && trade && (!trade.market || listing.market === trade.market) &&
    isDay(listing.listedOn) && listing.listedOn <= tradeDate &&
    (catalogDate === tradeDate || tradeNameMatches(listing, trade)))
}

function tradeListing(trade, date, current, currentDate, prior, priorDate) {
  const priorApplies = date < currentDate && date >= priorDate && matchesTrade(prior, trade, priorDate, date)
  if (priorApplies && current && current.isin && prior.isin) {
    if (current.isin !== prior.isin || current.listedOn !== prior.listedOn) return prior
    if (/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(prior.isin)) return current
  }
  return matchesTrade(current, trade, currentDate, date) ? current : priorApplies ? prior : undefined
}

function stockObservation(market, current, trade, catalog, prior, date) {
  const listing = trade && tradeListing(trade, date, current, catalog.data?.date, prior, catalog.previousData?.date)
  if (listing) {
    if (current && listing !== current) return { listing: current, quote: null }
    return { listing, quote: trade.price > 0 ? { ...trade, ...tradeValues(trade) } : null }
  }
  // Keep the current listing addressable when older trades belong to another issue.
  if (current && (catalog.data.date >= date || !trade || normalizeKrxSymbol(trade.name) === trade.symbol || !trade.name)) {
    return { listing: current, quote: null }
  }
  if (!trade) return { listing: current, quote: null }
  return { listing: { market, symbol: trade.symbol, name: listingDisplayName(trade.symbol, null, trade.name),
    fullName: nameText(trade.name), englishName: '', shareClass: '', listedOn: null }, quote: trade.price > 0 ? { ...trade, ...tradeValues(trade) } : null }
}

function positiveValue(raw) {
  const number = value(raw)
  return number !== null && number > 0 ? number : null
}

// ETF: NAV, net assets; ETN: indicative value (IV) per security and in total. Fields the API leaves out stay null.
function normalizeEtp(product, rows, date) {
  return unique(rows.flatMap(row => {
    const quote = observation(row, date, false)
    const symbol = normalizeKrxSymbol(row?.ISU_CD)
    const name = nameText(row?.ISU_NM)
    if (!quote || !symbol || !name) return []
    const index = nameText(row.IDX_IND_NM)
    return [{ ...quote, symbol, name, market: product, product,
      nav: product === 'ETF' ? positiveValue(row.NAV) : null,
      netAssets: product === 'ETF' ? nonnegativeInteger(row.INVSTASST_NETASST_TOTAMT) : null,
      indicativeValue: product === 'ETN' ? positiveValue(row.PER1SECU_INDIC_VAL) : null,
      indicativeValueAmount: product === 'ETN' ? nonnegativeInteger(row.INDIC_VAL_AMT) : null,
      underlying: index ? { name: index, value: value(row.OBJ_STKPRC_IDX), change: value(row.CMPPREVDD_IDX), changePercent: value(row.FLUC_RT_IDX) } : null }]
  }))
}

function normalize(path, rows, date) {
  const product = etpProduct(path)
  if (product) return normalizeEtp(product, rows, date)
  const [market, config] = Object.entries(endpoint).find(([, entry]) => Object.values(entry).includes(path))
  if (path === config.index) {
    const matches = rows.filter(row => row?.IDX_NM === config.name && row.IDX_CLSS === market)
    const quote = matches.length === 1 && observation(matches[0], date, true)
    return quote ? [{ ...quote, indexClass: market, indexName: config.name }] : []
  }
  if (path === config.listings) return unique(rows.flatMap(row => {
    const symbol = normalizeKrxSymbol(row?.ISU_SRT_CD)
    if (!symbol || row.MKT_TP_NM !== market || !nameText(row.ISU_ABBRV) ||
      !isDay(isoDay(row.LIST_DD)) || isoDay(row.LIST_DD) > date) return []
    return [{ symbol, market, name: nameText(row.ISU_ABBRV), englishName: nameText(row.ISU_ENG_NM),
      fullName: nameText(row.ISU_NM) || nameText(row.ISU_ABBRV),
      isin: row.ISU_CD, listedOn: isoDay(row.LIST_DD), shareClass: nameText(row.KIND_STKCERT_TP_NM) }]
  }))
  return unique(rows.flatMap(row => {
    const quote = observation(row, date, false)
    const symbol = normalizeKrxSymbol(row?.ISU_CD)
    if (!quote || row.MKT_NM !== market || !symbol) return []
    return [{ ...quote, symbol, name: nameText(row.ISU_NM), market }]
  }))
}

export function memberKrxCacheDir() {
  return process.env.KRX_MEMBER_CACHE_DIR?.trim() || fileURLToPath(new URL('.krx-cache/member/', import.meta.url))
}

export function configureMemberKrx({
  enabled = process.env.FINANCE_MEMBER_KRX,
  root = memberKrxCacheDir(),
  ...options
} = {}) {
  if (enabled === '1') return createKrxProvider({ historyCacheMs: 5 * 60_000, ...options, root, scheduledOnly: true })
}

export function createKrxProvider({
  key = process.env.KRX_API_KEY,
  root = fileURLToPath(new URL('.krx-cache/', import.meta.url)),
  fetchImpl = fetchKrx, retryDelays = [2_000, 5_000], timeouts = defaultTimeouts, clock = Date.now, scheduledOnly = false, calendar = createKrxCalendar(),
  // Opt-in: after the evening scheduled collection, fetch one capped batch of past ETF/ETN trading days.
  etpBackfillAuto = process.env.KRX_ETP_BACKFILL === '1',
  readHistoryFile = readFile,
  // An assembled history reads up to 500 day files. Daily bars change once a day, so a complete answer is reused.
  historyCacheMs = 0,
  log = scheduledOnly ? entry => console.info(JSON.stringify(entry)) : () => {},
} = {}) {
  const ledgerFile = join(root, 'krx-request-budget.json')
  const recoverySnapshot = (path, date) => join(root, 'krx-recovered-' + path.replaceAll('/', '-') + '-' + date + '.json')
  const cooldownFile = join(root, 'krx-regular-cooldown.json')
  const recoveryWindowFile = join(root, 'krx-recovery-window.json')
  const recoveryFile = join(root, 'krx-missing-recovery.json')
  const afterCheckFile = join(root, 'krx-after-hours-check.json')
  let afterCheck
  let collection
  let completedSlot
  let ledger
  let operation = Promise.resolve()
  const targetFor = () => scheduledOnly ? krxCollectionSession(clock(), calendar) : session(clock())
  const historyClosed = scheduledOnly ? calendar.closed : weekend
  const get = providerClient(async (url, options, timings) => {
    let response
    try {
      response = await fetchImpl(url, options, timings)
    } catch (error) {
      if (error instanceof ProviderError || options.signal.aborted) throw error
      if (isTransientNetworkError(error)) throw error
      throw new ProviderError(502, 'PROVIDER_UNAVAILABLE')
    }
    if (response.status === 429) {
      const header = response.headers.get('retry-after')
      const resume = header && /^\d+$/.test(header) ? clock() + Number(header) * 1000 : Date.parse(header ?? '')
      ledger.blockedUntil = Math.max(clock() + 30 * 60_000, Number.isFinite(+new Date(resume)) ? resume : 0)
      await persistLedger()
    }
    return response
  }, 150, { queue: true, detailedErrors: true, maxBytes: 4 * 1024 * 1024 })

  async function readJson(file) {
    try {
      return JSON.parse(await readFile(file, 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return undefined
      throw error
    }
  }

  async function persistLedger() {
    if (!(await save(ledgerFile, ledger))) throw new ProviderError(503, 'KRX_BACKFILL_BUDGET')
  }

  async function readLedger() {
    try {
      const saved = await readJson(ledgerFile)
      if (saved !== undefined) {
        if (!saved || !Array.isArray(saved.requests) || !saved.requests.every(Number.isFinite) ||
            !Number.isFinite(saved.blockedUntil) || !Number.isFinite(saved.lastDispatch)) throw new Error()
        return saved
      }
      const cooldown = await readJson(cooldownFile)
      if (cooldown !== undefined && !Number.isFinite(cooldown?.blockedUntil)) throw new Error()
      const now = clock()
      const requests = []
      for (const kstDate of [day(now + koreanOffset - dayMs), day(now + koreanOffset)]) {
        const prior = await readFile(join(root, 'backfill-' + kstDate + '.jsonl'), 'utf8').catch(error => {
          if (error.code === 'ENOENT') return ''
          throw error
        })
        let earlierUsage = 0
        for (const line of prior.split('\n').filter(Boolean)) {
          const record = JSON.parse(line)
          const at = Date.parse(record.at)
          if (!Number.isFinite(at)) throw new Error()
          if (at <= now - dayMs) continue
          if (record.event === 'request') requests.push(at)
          if (record.event === 'prior' && Number.isSafeInteger(record.count) && record.count > 0) {
            earlierUsage = Math.max(earlierUsage, Math.min(requestLimit, record.count))
          }
        }
        requests.push(...Array(earlierUsage).fill(Math.min(now, Date.parse(kstDate + 'T23:59:59.999+09:00'))))
      }
      // Preserve recent scheduled usage when starting from the legacy cache format.
      for (const path of services) {
        const { attempt, history } = await readSnapshot(path)
        const seen = new Set()
        for (const entry of [...history, attempt]) {
          for (const request of Array.isArray(entry?.requests) ? entry.requests : []) {
            const at = Date.parse(request?.at)
            const id = request?.at + ':' + request?.date + ':' + request?.attempt
            if (at <= now - dayMs || !Number.isFinite(at) || seen.has(id)) continue
            requests.push(at)
            seen.add(id)
          }
        }
      }
      return { requests, blockedUntil: cooldown?.blockedUntil ?? 0, lastDispatch: 0 }
    } catch {
      throw new ProviderError(503, 'KRX_BACKFILL_BUDGET')
    }
  }

  function exclusive(task) {
    const run = operation.then(async () => {
      await mkdir(root, { recursive: true, mode: 0o700 })
      // flock is released by the OS when the pipe closes, including on a crash.
      const lock = spawn('flock', ['-n', join(root, 'backfill.flock'), 'sh', '-c',
        'echo locked; cat >/dev/null'], { stdio: ['pipe', 'pipe', 'ignore'] })
      lock.stdin.on('error', () => {})
      lock.on('error', () => {})
      const closed = new Promise(resolve => lock.once('close', resolve))
      const acquired = await Promise.race([closed.then(() => false),
        new Promise(resolve => lock.stdout.once('data', chunk => resolve(chunk.toString().startsWith('locked'))))])
      try {
        if (!acquired) throw new ProviderError(503, 'KRX_BACKFILL_BUSY')
        ledger = await readLedger()
        return await task()
      } finally {
        lock.stdin.end()
        await closed
      }
    })
    operation = run.catch(() => {})
    return run
  }

  function remainingRequests(budget = ledger, now = clock()) {
    return Math.max(0, requestLimit - budget.requests.filter(at => at > now - dayMs).length)
  }

  async function reserveRequest() {
    const now = clock()
    if (now < ledger.blockedUntil || remainingRequests(ledger, now) <= 0) {
      throw new ProviderError(503, 'PROVIDER_RATE_LIMITED')
    }
    const wait = ledger.lastDispatch + 150 - Date.now()
    if (wait > 0) await delay(wait)
    ledger.requests = [...ledger.requests.filter(at => at > now - dayMs), now]
    ledger.lastDispatch = Date.now()
    await persistLedger()
  }
  const states = new Map()
  const pending = new Map()
  const mappingReported = new Map()
  const historyPending = new Map()
  const historyDone = new Map()
  let queue = Promise.resolve()

  async function request(path, date, { retries = 0, requests } = {}) {
    const url = new URL('https://data-dbg.krx.co.kr/svc/apis/' + path)
    url.searchParams.set('basDd', date.replaceAll('-', ''))
    const kind = requestKind(path)
    const timeoutMs = timeouts[kind] ?? defaultTimeouts[kind]
    for (let retry = 0; ; retry++) {
      let httpStatus = null
      const call = queue.then(async () => {
        await reserveRequest()
        const at = new Date(clock()).toISOString()
        const start = performance.now()
        let code = null
        const timings = { dnsMs: null, connectMs: null, tlsMs: null, headersMs: null, bodyMs: null, jsonMs: null }
        try {
          const body = await get(url, { AUTH_KEY: key.trim() }, timeoutMs, status => { httpStatus = status }, timings)
          if (!Array.isArray(body?.OutBlock_1)) throw new ProviderError(502, 'KRX_INVALID_RESPONSE')
          if (body.OutBlock_1.length === 0) return []
          const rows = normalize(path, body.OutBlock_1, date)
          if (!rows.length) throw new ProviderError(502, 'KRX_INVALID_OBSERVATIONS')
          if (kind === 'listings' && rows.length !== body.OutBlock_1.length)
            throw new ProviderError(502, 'KRX_INCOMPLETE_MASTER')
          return rows
        } catch (error) {
          code = { 400: 'KRX_INVALID_REQUEST', 401: 'KRX_AUTH_REJECTED', 403: 'KRX_ACCESS_DENIED' }[httpStatus]
            ?? (error.transientNetwork === true ? 'PROVIDER_CONNECTION_ERROR' : error.code) ?? 'KRX_UNAVAILABLE'
          if (code === error.code) throw error
          throw new ProviderError(502, code)
        } finally {
          const entry = { at, date, attempt: retry + 1, httpStatus, timeoutMs, timings, elapsedMs: Math.round(performance.now() - start), code,
            ...(code === 'PROVIDER_TIMEOUT' && { timeoutStage: httpStatus === null ? 'before-headers' : 'body' }) }
          requests?.push(entry)
          log({ event: 'krx-request', endpoint: path, ...entry })
        }
      })
      queue = call.catch(() => {})
      try {
        return await call
      } catch (error) {
        const transient = retryableHttp.has(httpStatus) || error.code === 'PROVIDER_TIMEOUT'
          || error.code === 'PROVIDER_CONNECTION_ERROR'
        if (!transient || retry >= retries) throw error
        await delay(retryDelays[retry])
      }
    }
  }

  async function save(file, state, { createOnly = false } = {}) {
    const temp = file + '.' + randomUUID() + '.tmp'
    try {
      await mkdir(root, { recursive: true, mode: 0o700 })
      await writeFile(temp, JSON.stringify(state), { mode: 0o600, flag: 'wx' })
      if (createOnly) {
        // Publish the complete file atomically without replacing a concurrent import.
        await link(temp, file)
        await unlink(temp)
      } else await rename(temp, file)
    } catch {
      await unlink(temp).catch(() => {})
      return false
    }
    return true
  }

  const historyFile = (market, date) => join(root, 'ohlcv-' + market + '-' + date + '.json')
  const pendingHistoryReads = new Map()
  const maxSharedHistoryReads = 8

  async function readHistory(market, date) {
    const path = historyFile(market, date)
    while (!pendingHistoryReads.has(path) && pendingHistoryReads.size >= maxSharedHistoryReads) {
      await Promise.race(pendingHistoryReads.values())
    }
    if (!pendingHistoryReads.has(path)) {
      pendingHistoryReads.set(path, readHistoryDay(path, date).finally(() => pendingHistoryReads.delete(path)))
    }
    return pendingHistoryReads.get(path)
  }

  async function readHistoryDay(path, date) {
    // Only ENOENT denotes a missing day. Backfill must preserve unreadable or invalid files.
    let stored
    try {
      stored = JSON.parse(await readHistoryFile(path, 'utf8'))
    } catch (error) {
      return error.code === 'ENOENT' ? undefined : null
    }
    if (stored?.date !== date || !Array.isArray(stored.rows) ||
        (stored.noTrades !== undefined && (!Array.isArray(stored.noTrades) ||
          !stored.noTrades.every(code => typeof code === 'string' && codePattern.test(code))))) return null
    const symbols = new Set()
    for (const row of stored.rows) {
      if (!Array.isArray(row) || row.length !== 6) return null
      const [symbol, open, high, low, price, volume] = row
      if (typeof symbol !== 'string' || !codePattern.test(symbol) || symbols.has(symbol) ||
          !toBar({ symbol, open, high, low, price, volume })) return null
      symbols.add(symbol)
    }
    const tradeData = stored.tradeData
    if (tradeData !== undefined && (!tradeData || typeof tradeData !== 'object' || Array.isArray(tradeData) ||
      !Object.entries(tradeData).every(([symbol, values]) => codePattern.test(symbol) &&
        Array.isArray(values) && values.length === 3 && values.every(number => number === null || validTradeValue(number))))) return null
    return stored
  }

  async function saveHistory(market, date, rows, options) {
    const bars = rows.map(toBar).filter(Boolean)
    const noTrades = rows.filter(row => row.volume === 0).map(row => row.symbol)
    if (rows.length && !bars.length && !noTrades.length) throw new ProviderError(502, 'KRX_INVALID_OBSERVATIONS')
    // Keep six-column OHLCV rows readable by existing releases and the importer.
    const tradeData = Object.fromEntries(rows.map(row => {
      const { turnover, marketCap, listedShares } = tradeValues(row)
      return [row.symbol, [turnover, marketCap, listedShares]]
    }).filter(([, values]) => values.some(validTradeValue)))
    const stored = await save(historyFile(market, date), { date, rows: bars, noTrades, tradeData }, options)
    if (!stored) throw new ProviderError(503, 'KRX_HISTORY_CACHE_FAILED')
  }

  async function saveLatestHistory(path, date, rows) {
    const market = markets.find(name => endpoint[name].trades === path) ?? etpProduct(path)
    if (!market) return
    if ((await readHistory(market, date))?.rows.length) return
    const stored = saveHistory(market, date, rows)
    if (scheduledOnly) await stored
    else await stored.catch(() => {})
  }

  const indexFile = (market, date) => join(root, 'index-' + market + '-' + date + '.json')
  const validIndexRow = (row, market, date) => row?.tradingDate === date && row.indexClass === market &&
    row.indexName === endpoint[market].name && row.source === source && Number.isFinite(row.price) && row.price > 0

  // One file per official index day. Like readHistory: undefined is a day never saved, null a file that cannot be
  // trusted, and { row: null } a weekday KRX answered with no session (only written outside the known calendar).
  async function readIndexDay(market, date) {
    let stored
    try {
      // One open without following links, and type and size read from that same handle.
      const handle = await open(indexFile(market, date), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const info = await handle.stat()
        if (!info.isFile() || info.size > 65_536) return null
        stored = JSON.parse(await handle.readFile('utf8'))
      } finally {
        await handle.close()
      }
    } catch (error) {
      return error.code === 'ENOENT' ? undefined : null
    }
    if (stored?.row === null && stored.date === date) return stored
    return validIndexRow(stored?.row, market, date) ? stored : null
  }

  async function saveIndexDay(market, date, rows, collectedAt = new Date(clock()).toISOString(), options) {
    const row = rows[0] ?? null
    if (row && !validIndexRow(row, market, date)) throw new ProviderError(502, 'KRX_INVALID_OBSERVATIONS')
    const stored = await save(indexFile(market, date), row ? { row, collectedAt } : { row: null, date }, options)
    if (!stored) throw new ProviderError(503, 'KRX_HISTORY_CACHE_FAILED')
  }

  // The history is a by-product of the regular collection: failing to keep a day must not fail the snapshot itself.
  async function saveLatestIndex(path, date, rows, collectedAt) {
    const market = markets.find(name => endpoint[name].index === path)
    if (!market || (await readIndexDay(market, date))?.row) return
    await saveIndexDay(market, date, rows, collectedAt).catch(() => log({ event: 'krx-index-history', market, date, persisted: false }))
  }

  async function readSnapshot(path) {
    const file = join(root, path.replaceAll('/', '-') + '.json')
    const stored = await readFile(file, 'utf8').then(JSON.parse).catch(() => null)
    const valid = data => isDay(data?.date) && Array.isArray(data.rows) && data.rows.length
    if (stored?.version !== 1 || !Array.isArray(stored.history) || (stored.data && !valid(stored.data))) {
      return { version: 1, history: [] }
    }
    if (stored.previousData && !valid(stored.previousData)) delete stored.previousData
    return stored
  }

  async function readState(path) {
    if (!states.has(path)) {
      const stored = await readSnapshot(path)
      if (!states.has(path)) states.set(path, stored)
    }
    return states.get(path)
  }

  async function refresh(path, target) {
    const file = join(root, path.replaceAll('/', '-') + '.json')
    const previous = await readState(path)
    const state = { ...previous }
    const metadataRefresh = path.endsWith('_base_info') && state.data?.date === target.date &&
      state.data.rows.some(row => !row.fullName)
    const alreadyAttempted = state.attempt?.date === target.date && (scheduledOnly
      ? Date.parse(state.attempt.at) >= target.slotStart : state.attempt.slot >= target.slot)
    if (!key?.trim() || (!metadataRefresh && state.data?.date >= target.date) ||
      (scheduledOnly && (!target.canCollect)) ||
      (alreadyAttempted && (scheduledOnly || !metadataRefresh || state.attempt.metadataRefresh))) return previous
    if (scheduledOnly && !path.endsWith('_base_info')) {
      const recovered = (await readJson(recoveryFile))?.[path + ':' + target.date]
      if (recovered && recovered.status !== 'available' && Date.parse(recovered.at) >= target.slotStart) {
        return previous
      }
    }
    const attempt = { date: target.date, slot: target.slot, at: new Date(clock()).toISOString(), result: 'empty', metadataRefresh, requests: [] }
    if (scheduledOnly) {
      // Reserve this window on disk before calling upstream. A restart must not
      // turn a previously dispatched request into another request in the same slot.
      const reservation = { ...previous, attempt: { ...attempt, result: 'pending' } }
      if (!(await save(file, reservation))) {
        const failed = { ...previous, attempt: { ...attempt, result: 'error', code: 'KRX_REGULAR_CACHE_FAILED' } }
        states.set(path, failed)
        return failed
      }
      states.set(path, reservation)
    }
    try {
      // On a cold cache, step past consecutive closed or unpublished days.
      for (let offset = 0; offset < (scheduledOnly || state.data ? 1 : 8); offset++) {
        const date = day(Date.parse(target.date) - offset * dayMs)
        if (weekend(date)) continue
        const staged = await readFile(recoverySnapshot(path, date), 'utf8').then(JSON.parse).catch(() => null)
        const rows = staged?.date === date && Array.isArray(staged.rows) && staged.rows.length ? staged.rows :
          await request(path, date, { retries: offset === 0 ? 2 : 0, requests: attempt.requests })
        if (!rows.length) continue
        if (path.endsWith('_base_info') && state.data) {
          const market = rows[0].market
          const trades = (await readState(endpoint[market].trades)).data
          const codes = new Set(rows.map(row => row.symbol))
          const traded = new Map(trades?.date === date ? trades.rows.map(row => [row.symbol, row]) : [])
          const missingKnownIssue = state.data.rows.some(row => !codes.has(row.symbol) &&
            matchesTrade(row, traded.get(row.symbol), state.data.date, date))
          if (rows.length < state.data.rows.length * 0.9 || missingKnownIssue)
            throw new ProviderError(502, 'KRX_INCOMPLETE_MASTER')
        }
        await saveLatestHistory(path, date, rows)
        const collectedAt = new Date(clock()).toISOString()
        await saveLatestIndex(path, date, rows, collectedAt)
        if (state.data && state.data.date < date) state.previousData = state.data
        state.data = { date, collectedAt, rows }
        attempt.result = date === target.date ? 'available' : 'fallback'
        break
      }
    } catch (error) {
      attempt.result = 'error'
      attempt.code = error instanceof ProviderError ? error.code : 'KRX_UNAVAILABLE'
    }
    state.attempt = attempt
    state.history = [...state.history, attempt].slice(-45)
    const persisted = await save(file, state)
    const published = persisted ? state : {
      ...previous, attempt: { ...attempt, result: 'error', code: 'KRX_REGULAR_CACHE_FAILED' },
    }
    states.set(path, published)
    if (persisted && attempt.result === 'available') await unlink(recoverySnapshot(path, target.date)).catch(() => {})
    const previousTradingDate = tradingCandidates(day(Date.parse(target.date) - dayMs), historyClosed).next().value
    const pendingPublication = published.attempt.result === 'empty' && scheduledOnly && !target.recoveryWindow &&
      previousTradingDate !== undefined && published.data?.date === previousTradingDate
    log({ event: 'krx-collection', endpoint: path, date: attempt.date, at: attempt.at,
      result: published.attempt.result, code: published.attempt.code, latestDate: published.data?.date ?? null,
      collectedAt: published.data?.collectedAt ?? null, persisted, pendingPublication,
      elapsedMs: attempt.requests.reduce((total, request) => total + request.elapsedMs, 0),
      httpStatus: attempt.requests.at(-1)?.httpStatus ?? null, retries: Math.max(0, attempt.requests.length - 1) })
    return published
  }

  async function load(path, target = targetFor()) {
    if (scheduledOnly) return readState(path)
    if (!key?.trim()) return readState(path)
    if (!pending.has(path)) pending.set(path, exclusive(() => {
      states.delete(path)
      return refresh(path, target)
    }).finally(() => pending.delete(path)))
    return pending.get(path)
  }

  function metadata(state, target) {
    const current = Boolean(state.data?.date >= target.date)
    const reason = !key?.trim() ? 'provider-not-configured'
      : scheduledOnly && !target.known ? 'provider-not-configured'
        : target.closed ? 'weekend'
          : current ? (target.weekend ? 'weekend' : target.beforeClose ? 'before-collection' : null)
        : state.attempt?.date === target.date && state.attempt?.result === 'error' ? 'provider-error' : 'not-published'
    return { status: !state.data ? 'unavailable' : current ? 'available' : 'stale',
      reason, collectedAt: state.data?.collectedAt ?? null, source,
      lastAttemptAt: state.attempt?.at ?? null, usingPreviousClose: Boolean(state.data && !current),
      ...(state.attempt?.date === target.date && state.attempt.result === 'error' && { errorCode: state.attempt.code }),
    }
  }

  async function stockHistory(symbol) {
    const target = targetFor()
    const catalogs = await Promise.all(markets.map(market => load(endpoint[market].listings, target)))
    const current = catalogs.map(state => state.data?.rows.find(row => row.symbol === symbol))
    const candidates = current.some(Boolean) ? markets.filter((_, index) => current[index]) : markets
    const matches = (await Promise.all(candidates.map(async market => {
      const catalog = catalogs[markets.indexOf(market)]
      const listing = catalog.data?.rows.find(row => row.symbol === symbol)
      const prior = catalog.previousData?.rows.find(row => row.symbol === symbol)
      const trades = await load(endpoint[market].trades, target)
      const trade = trades.data?.rows.find(row => row.symbol === symbol)
      const observation = stockObservation(market, listing, trade, catalog, prior, trades.data?.date)
      const noTrade = trade?.volume === 0 && (observation.quote !== null ||
        Boolean(tradeListing(trade, trades.data.date, listing, catalog.data?.date, prior, catalog.previousData?.date)))
      return { trades, ...observation, noTrade }
    }))).filter(result => result.listing)
    if (matches.length !== 1) {
      if (catalogs.some(state => !state.data)) {
        const reasons = catalogs.map(state => metadata(state, target).reason)
        if (reasons.includes('provider-not-configured')) throw new ProviderError(503, 'KRX_NOT_CONFIGURED')
        if (reasons.includes('provider-error')) throw new ProviderError(503, 'KRX_UNAVAILABLE')
      }
      return null
    }
    const [{ listing, trades, quote: latestQuote, noTrade: latestNoTrade }] = matches
    const { market, listedOn, fullName, shareClass } = listing
    const latest = trades.data ?? null
    const latestDate = latest?.date ?? null
    const bars = []
    let stoppedAt = null
    let stoppedReason = null
    let shortfallReason = null
    const { reason, errorCode, lastAttemptAt, usingPreviousClose } = metadata(trades, target)
    const isLatest = latestDate === target.date && Boolean(latestQuote && toBar(latestQuote))
    const latestStatus = isLatest ? 'current'
      : errorCode === 'PROVIDER_TIMEOUT' ? 'provider-timeout'
        : ['KRX_HISTORY_CACHE_FAILED', 'KRX_REGULAR_CACHE_FAILED'].includes(errorCode) ? 'cache-write-failed'
          : errorCode ? 'provider-error' : latestQuote ? 'stale' : 'unavailable'
    for (const date of latestDate ? tradingCandidates(latestDate, historyClosed) : []) {
      if (bars.length >= historySessions) break
      if (listedOn && date < listedOn) {
        shortfallReason = 'listed-recently'
        break
      }
      if (date !== latestDate && !listedOn) {
        shortfallReason = 'listing-date-unavailable'
        break
      }
      const cached = date === latestDate ? null : await readHistory(market, date)
      // Historical imports use an empty market file as a non-session marker.
      // Within the scheduled calendar's coverage, trust its session dates.
      if (cached?.rows.length === 0 && !cached.noTrades?.length && (!scheduledOnly || !calendar.known(date))) continue
      const row = date === latestDate ? latestQuote && toBar(latestQuote)
        : cached?.rows.find(([code]) => code === symbol)
      if (!row) {
        stoppedAt = date
        const noTrade = date === latestDate ? latestNoTrade : cached?.noTrades?.includes(symbol)
        stoppedReason = date === latestDate || cached ? 'missing-observation' : 'not-collected'
        shortfallReason = noTrade ? 'no-trade' : stoppedReason
        break
      }
      const [, open, high, low, close, volume] = row
      const [turnover = null, marketCap = null, listedShares = null] = cached?.tradeData?.[symbol] ?? []
      const values = date === latestDate ? tradeValues(latestQuote) : { turnover, marketCap, listedShares }
      bars.push({ tradingDate: date, open, high, low, close, volume, ...values })
    }
    const firstDate = bars.at(-1)?.tradingDate ?? null
    const lastDate = bars[0]?.tradingDate ?? null
    const coverage = {
      requestedSessions: historySessions, availableSessions: bars.length, firstDate, lastDate,
      contiguous: bars.length > 0, requestedPeriodComplete: isLatest && bars.length === historySessions,
      shortfallReason, targetDate: target.date, isLatest, latestStatus,
      marketClosed: calendar.closed(target.today ?? day(clock() + koreanOffset)),
    }
    return { symbol, name: listingDisplayName(symbol, listing), fullName, shareClass, market, source,
      identity: { symbol, market, shareClass, isin: /^KR[A-Z0-9]{10}$/.test(listing.isin ?? '') ? listing.isin : null,
        tradingDate: latestQuote?.tradingDate ?? null },
      quote: latestQuote, reason, errorCode,
      latestDate, collectedAt: latest?.collectedAt ?? null, lastAttemptAt, usingPreviousClose, stoppedAt, stoppedReason,
      coverage,
      afterHours: afterHours(target),
      // Legacy completeness describes only the returned contiguous segment.
      history: { currency: 'KRW', timeZone: 'Asia/Seoul', adjustment: 'unadjusted',
        volumeAdjustment: 'unadjusted',
        completeness: coverage.contiguous ? 'complete' : 'missing-observations', bars: bars.reverse() } }
  }

  const etpItem = (row, tradingDate) => ({ symbol: row.symbol, name: row.name, fullName: row.name, englishName: '', shareClass: '',
    listedOn: null, market: row.product, product: row.product,
    quote: row.price > 0 ? { price: row.price, change: row.change, changePercent: row.changePercent, open: row.open, high: row.high,
      low: row.low, volume: row.volume, ...tradeValues(row), tradingDate, observedAt: row.observedAt, source } : null,
    details: { nav: row.nav ?? null, netAssets: row.netAssets ?? null, indicativeValue: row.indicativeValue ?? null,
      indicativeValueAmount: row.indicativeValueAmount ?? null, underlying: row.underlying ?? null } })

  // Same response shape as stocks(); ETF/ETN have no listings catalog, so trades metadata stands in for both.
  async function etpList(product, { q, symbol, symbols } = {}) {
    const target = targetFor()
    const trades = await load(etpEndpoint[product], target)
    const term = q?.trim().normalize('NFC').toLowerCase()
    const wanted = symbols ? new Set(symbols) : symbol ? new Set([symbol]) : null
    const items = (trades.data?.rows ?? []).filter(row => (!wanted || wanted.has(row.symbol))
      && (!term || row.symbol.toLowerCase().includes(term) || row.name.normalize('NFC').toLowerCase().includes(term)))
      .map(row => etpItem(row, trades.data.date))
    if (term) items.sort((a, b) => Number(b.symbol === term.toUpperCase()) - Number(a.symbol === term.toUpperCase()))
    const status = metadata(trades, target)
    return { market: product, listings: status, trades: { ...status, tradingDate: trades.data?.date ?? null },
      afterHours: afterHours(target), listingDate: trades.data?.date ?? null, items: wanted ? items : items.slice(0, 20) }
  }

  // Watchlist sparklines: the last `count` confirmed closes from the saved daily files, read once for all symbols of a
  // market. A symbol's series stops at its first gap; this never fetches history upstream and interpolates nothing.
  const recentMemo = new Map()
  async function recentCloses(market, symbols, count = 20) {
    const trades = await load(etpEndpoint[market] ?? endpoint[market].trades, targetFor())
    const latest = trades.data
    const result = new Map()
    if (!latest) return result
    const open = new Map()
    for (const symbol of new Set(symbols)) {
      const memo = recentMemo.get(market + '|' + symbol + '|' + latest.date)
      if (memo) result.set(symbol, memo)
      else open.set(symbol, [])
    }
    const finish = symbol => {
      const series = open.get(symbol).reverse()
      open.delete(symbol)
      if (series.length < 2) return
      const value = { closes: series.map(entry => entry[1]), from: series[0][0], to: series.at(-1)[0] }
      result.set(symbol, value)
      if (series.length === count) {
        if (recentMemo.size >= 400) recentMemo.delete(recentMemo.keys().next().value)
        recentMemo.set(market + '|' + symbol + '|' + latest.date, value)
      }
    }
    if (!open.size) return result
    for (const date of tradingCandidates(latest.date, historyClosed)) {
      const cached = date === latest.date ? null : await readHistory(market, date)
      if (cached?.rows.length === 0 && !cached.noTrades?.length && (!scheduledOnly || !calendar.known(date))) continue
      if (date !== latest.date && !cached) break
      const closes = new Map(date === latest.date
        ? latest.rows.flatMap(row => toBar(row) ? [[row.symbol, row.price]] : [])
        : cached.rows.map(row => [row[0], row[4]]))
      for (const [symbol, series] of [...open]) {
        if (!closes.has(symbol)) { finish(symbol); continue }
        series.push([date, closes.get(symbol)])
        if (series.length === count) finish(symbol)
      }
      if (!open.size) break
    }
    for (const symbol of [...open.keys()]) finish(symbol)
    return result
  }

  // ETF/ETN chart history: the latest collected snapshot plus saved daily files, walking back until the first trading
  // day that was not collected. Reading a chart never triggers a history backfill.
  async function etpHistory(symbol) {
    const target = targetFor()
    const states = await Promise.all(krxProducts.map(product => load(etpEndpoint[product], target)))
    const found = krxProducts.flatMap((product, index) => {
      const row = states[index].data?.rows.find(item => item.symbol === symbol)
      return row ? [{ product, row, trades: states[index] }] : []
    })
    if (found.length !== 1) return null
    const [{ product, row, trades }] = found
    const latestDate = trades.data.date
    const { reason, errorCode, lastAttemptAt, usingPreviousClose } = metadata(trades, target)
    const item = etpItem(row, latestDate)
    const bars = []
    let stoppedAt = null, stoppedReason = null, shortfallReason = null
    for (const date of tradingCandidates(latestDate, historyClosed)) {
      if (bars.length >= historySessions) break
      const cached = date === latestDate ? null : await readHistory(product, date)
      if (cached?.rows.length === 0 && !cached.noTrades?.length && (!scheduledOnly || !calendar.known(date))) continue
      const bar = date === latestDate ? item.quote && toBar(item.quote) : cached?.rows.find(([code]) => code === symbol)
      if (!bar) {
        stoppedAt = date
        stoppedReason = date === latestDate || cached ? 'missing-observation' : 'not-collected'
        shortfallReason = (date === latestDate ? row.volume === 0 : cached?.noTrades?.includes(symbol)) ? 'no-trade' : stoppedReason
        break
      }
      const [, open, high, low, close, volume] = Array.isArray(bar) ? bar : [symbol, bar.open, bar.high, bar.low, bar.close, bar.volume]
      const [turnover = null, marketCap = null, listedShares = null] = cached?.tradeData?.[symbol] ?? []
      bars.push({ tradingDate: date, open, high, low, close, volume, ...(date === latestDate ? tradeValues(row) : { turnover, marketCap, listedShares }) })
    }
    const isLatest = latestDate === target.date && bars.length > 0
    const coverage = { requestedSessions: historySessions, availableSessions: bars.length, firstDate: bars.at(-1)?.tradingDate ?? null,
      lastDate: bars[0]?.tradingDate ?? null, contiguous: bars.length > 0, requestedPeriodComplete: isLatest && bars.length === historySessions,
      shortfallReason, targetDate: target.date, isLatest,
      latestStatus: isLatest ? 'current' : errorCode ? 'provider-error' : item.quote ? 'stale' : 'unavailable',
      marketClosed: calendar.closed(target.today ?? day(clock() + koreanOffset)) }
    return { symbol, name: row.name, fullName: row.name, shareClass: '', market: product, product, source,
      identity: { symbol, market: product, shareClass: null, isin: null, tradingDate: latestDate },
      quote: item.quote, details: item.details, reason, errorCode, latestDate, collectedAt: trades.data.collectedAt ?? null, lastAttemptAt,
      usingPreviousClose, stoppedAt, stoppedReason, coverage, afterHours: afterHours(target),
      history: { currency: 'KRW', timeZone: 'Asia/Seoul', adjustment: 'unadjusted', volumeAdjustment: 'unadjusted',
        completeness: coverage.contiguous ? 'complete' : 'missing-observations', bars: bars.reverse() } }
  }

  // Past-day backfill of one-request-per-day series. ETF/ETN trades and the official KOSPI/KOSDAQ index share the
  // planner and every limit; each keeps its own progress file and rolling daily allowance.
  const etpSeries = {
    names: krxProducts, event: 'krx-etp-backfill', progressFile: join(root, 'etp-backfill.json'),
    path: name => etpEndpoint[name], read: readHistory, save: saveHistory,
    saved: cached => Boolean(cached.rows.length || cached.noTrades?.length),
    snapshotRows: (snapshot, date) => [snapshot.data, snapshot.previousData].find(data => data?.date === date)?.rows,
  }
  const indexSeries = {
    names: markets, event: 'krx-index-backfill', progressFile: join(root, 'index-backfill.json'),
    path: name => endpoint[name].index, read: readIndexDay,
    save: (market, date, rows, options) => saveIndexDay(market, date, rows, undefined, options),
    saved: cached => Boolean(cached.row),
    // Fetched again rather than copied from a snapshot: the stored day carries its own collection time.
    snapshotRows: () => undefined,
  }

  async function readEtpProgress(etpProgressFile) {
    const saved = await readJson(etpProgressFile).catch(() => { throw new ProviderError(503, 'KRX_HISTORY_CACHE_FAILED') })
    if (saved === undefined) return { version: 1, requests: [], pausedUntil: 0, resumeFrom: null, dates: {} }
    if (saved?.version !== 1 || !Array.isArray(saved.requests) || !saved.requests.every(Number.isFinite) ||
        !Number.isFinite(saved.pausedUntil) || !saved.dates || typeof saved.dates !== 'object' || Array.isArray(saved.dates)) {
      throw new ProviderError(503, 'KRX_HISTORY_CACHE_FAILED')
    }
    return saved
  }

  // Newest to oldest from the latest ETF/ETN snapshot. A day already saved (with rows, or confirmed empty) is skipped;
  // a product stops once it has targetSessions saved or planned sessions. Days that failed in the last 20 hours wait.
  async function planEtpBackfill(series, { targetSessions = etpTargetSessions, progress } = {}) {
    if (!Number.isInteger(targetSessions) || targetSessions < 1 || targetSessions > historySessions) {
      throw new ProviderError(400, 'KRX_INVALID_RECOVERY_PLAN')
    }
    const snapshots = await Promise.all(series.names.map(product => readSnapshot(series.path(product))))
    const latestDate = snapshots.map(state => state.data?.date).filter(Boolean).sort().at(-1) ?? null
    const products = Object.fromEntries(series.names.map(product => [product,
      { cachedSessions: 0, emptyDays: 0, plannedSessions: 0, waiting: 0, oldestCached: null }]))
    const tasks = []
    if (!latestDate) return { latestDate, targetSessions, products, tasks }
    const progressDates = progress?.dates ?? {}
    for (const date of tradingCandidates(latestDate, historyClosed)) {
      const open = series.names.filter(product => {
        const { cachedSessions, plannedSessions, waiting } = products[product]
        return cachedSessions + plannedSessions + waiting < targetSessions
      })
      if (!open.length) break
      for (const product of open) {
        const summary = products[product]
        const cached = await series.read(product, date)
        if (cached === null) throw new ProviderError(503, 'KRX_HISTORY_CACHE_FAILED')
        if (cached) {
          if (series.saved(cached)) { summary.cachedSessions++; summary.oldestCached = date }
          else summary.emptyDays++
          continue
        }
        const snapshotRows = series.snapshotRows(snapshots[series.names.indexOf(product)], date)
        const previous = progressDates[product + ':' + date]
        if (!snapshotRows && ['pending', 'error', 'not-published'].includes(previous?.status)
            && Date.parse(previous.at) > clock() - 20 * 3_600_000) { summary.waiting++; continue }
        summary.plannedSessions++
        tasks.push({ product, date, snapshotRows })
      }
    }
    return { latestDate, targetSessions, products, tasks }
  }

  async function runEtpBackfill(series, { maxRequests = etpDailyRequests, targetSessions = etpTargetSessions, dryRun = true, internal = false, signal } = {}) {
    if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > etpDailyRequests) {
      throw new ProviderError(400, 'KRX_INVALID_RECOVERY_PLAN')
    }
    const progress = await readEtpProgress(series.progressFile)
    const now = clock()
    const budget = dryRun ? await readLedger() : ledger
    const usedToday = progress.requests.filter(at => at > now - dayMs).length
    const sharedRemaining = remainingRequests(budget, now)
    const pausedUntil = Math.max(progress.pausedUntil, budget.blockedUntil)
    const allowance = now < pausedUntil ? 0 : Math.max(0, Math.min(maxRequests, etpDailyRequests - usedToday, sharedRemaining - etpReserve))
    // Which bound ends this run: the run cap, the 100/day ETF/ETN cap, or the reserve kept for the scheduled collection.
    const limitReason = [['RUN_LIMIT', maxRequests], ['KRX_ETP_DAILY_LIMIT', etpDailyRequests - usedToday],
      ['KRX_SHARED_RESERVE', sharedRemaining - etpReserve]].sort((a, b) => a[1] - b[1])[0][0]
    const plan = await planEtpBackfill(series, { targetSessions, progress })
    const requestTasks = plan.tasks.filter(task => !task.snapshotRows).length
    const result = {
      dryRun, latestDate: plan.latestDate, targetSessions, products: plan.products,
      requestsNeeded: requestTasks, usedLast24h: usedToday, sharedRemaining, reserve: etpReserve, allowance,
      estimatedDays: requestTasks ? Math.ceil(requestTasks / etpDailyRequests) : 0,
      pausedUntil: pausedUntil > now ? new Date(pausedUntil).toISOString() : null,
      resumeFrom: progress.resumeFrom, requested: 0, saved: 0, notPublished: 0, failures: [], stopped: null,
    }
    if (dryRun) return result
    if (!key?.trim()) throw new ProviderError(503, 'KRX_NOT_CONFIGURED')
    const inCollectionWindow = () => {
      if (internal) return false
      const at = clock()
      const session = krxCollectionSession(at, calendar)
      return session.canCollect && at - session.guardStart < 45 * 60_000
    }
    if (inCollectionWindow()) throw new ProviderError(503, 'KRX_BACKFILL_COLLECTION_WINDOW')
    if (now < pausedUntil) { result.stopped = 'PROVIDER_RATE_LIMITED'; return result }
    const persist = async () => {
      progress.requests = progress.requests.filter(at => at > clock() - dayMs)
      if (!(await save(series.progressFile, progress))) throw new ProviderError(503, 'KRX_HISTORY_CACHE_FAILED')
    }
    for (const { product, date, snapshotRows } of plan.tasks) {
      if (signal?.aborted) { result.stopped = 'ABORTED'; break }
      if (inCollectionWindow()) { result.stopped = 'KRX_BACKFILL_COLLECTION_WINDOW'; break }
      if (await series.read(product, date)) continue
      if (snapshotRows) {
        await series.save(product, date, snapshotRows, { createOnly: true })
        result.saved++
        continue
      }
      if (result.requested >= allowance) { result.stopped = limitReason; break }
      if (clock() < ledger.blockedUntil) { result.stopped = 'PROVIDER_RATE_LIMITED'; break }
      // Reserve the attempt before dispatch, as the shared ledger does. A crash
      // must not restore an extra slot in the rolling ETP allowance.
      const at = clock()
      const outcome = { status: 'pending', at: new Date(at).toISOString() }
      progress.requests.push(at)
      progress.dates[product + ':' + date] = outcome
      progress.resumeFrom = date
      result.resumeFrom = date
      await persist()
      result.requested++
      try {
        const rows = await request(series.path(product), date)
        if (await series.read(product, date)) outcome.status = 'already-saved'
        else if (rows.length) {
          await series.save(product, date, rows, { createOnly: true })
          outcome.status = 'available'
          result.saved++
        } else {
          // The member calendar identifies actual trading sessions. An empty
          // response there is provisional, not a permanent holiday marker.
          if (!scheduledOnly || !calendar.known(date)) await series.save(product, date, [], { createOnly: true })
          outcome.status = 'not-published'
          result.notPublished++
        }
      } catch (error) {
        outcome.status = 'error'
        outcome.code = error.code ?? 'KRX_UNAVAILABLE'
        result.failures.push({ product, date, code: outcome.code })
        if (outcome.code === 'PROVIDER_RATE_LIMITED') {
          progress.pausedUntil = Math.max(clock() + etpPauseMs, ledger.blockedUntil)
          result.pausedUntil = new Date(progress.pausedUntil).toISOString()
        }
        if (backfillStopCodes.has(outcome.code)) result.stopped = outcome.code
      }
      await persist()
      if (result.stopped) break
    }
    log({ event: series.event, ...result, products: undefined })
    return result
  }

  // Official daily index history, newest saved day backwards until the first day that was never collected, so a
  // return measured over it cannot silently start from an older close than the real one. Reads files only.
  async function indexHistory(market) {
    const state = await readState(endpoint[market].index)
    const snapshots = new Map([state.previousData, state.data].filter(Boolean)
      .map(data => [data.date, { row: data.rows[0], collectedAt: data.collectedAt ?? null }])
      .filter(([date, entry]) => validIndexRow(entry.row, market, date)))
    const latestDate = [...snapshots.keys()].sort().at(-1) ?? null
    const bars = []
    let stoppedAt = null
    for (const date of latestDate ? tradingCandidates(latestDate, historyClosed) : []) {
      if (bars.length >= historySessions) break
      const stored = await readIndexDay(market, date)
      if (stored?.row === null && (!scheduledOnly || !calendar.known(date))) continue
      const entry = stored?.row ? stored : snapshots.get(date)
      if (!entry) { stoppedAt = date; break }
      bars.push({ tradingDate: date, close: entry.row.price, changePercent: entry.row.changePercent ?? null,
        source, collectedAt: entry.collectedAt ?? null })
    }
    return { market, source, status: bars.length ? 'available' : 'unavailable', latestDate, stoppedAt,
      firstDate: bars.at(-1)?.tradingDate ?? null, bars: bars.reverse() }
  }

  // Confirmed closes for a valuation day, from the saved daily files only. The session is the last trading day on or
  // before `date`; a day whose stock files were not collected makes the whole answer pending. A symbol's type is the
  // file that lists it, with or without a trade. A symbol that did not trade keeps its last saved close (with that day
  // as its price date), at most 30 days back: a stock regardless of the ETF/ETN files, a fund only while its own product
  // file is present for every day walked. A symbol whose type cannot be told gets no price.
  async function closesOn(date, symbols) {
    const prices = new Map()
    const open = new Map(symbols.map(symbol => [symbol, null]))
    let session = null
    let sessionComplete = false
    const missing = new Set()
    const groups = [...markets, ...krxProducts]
    const kindOf = group => markets.includes(group) ? 'stock' : group
    const snapshots = new Map(await Promise.all(groups.map(async group => {
      const { data, previousData } = await readState(etpEndpoint[group] ?? endpoint[group].trades)
      return [group, [data, previousData].filter(Boolean)]
    })))
    let walked = 0
    for (const candidate of tradingCandidates(date, historyClosed)) {
      if (session && (!open.size || Date.parse(date) - Date.parse(candidate) > 30 * dayMs)) break
      if (++walked > 45) break
      const days = await Promise.all(groups.map(async group => {
        const cached = await readHistory(group, candidate)
        if (cached) return { rows: cached.rows.map(row => [row[0], row[4]]), idle: cached.noTrades ?? [],
          empty: !cached.rows.length && !cached.noTrades?.length }
        const snapshot = snapshots.get(group).find(data => data.date === candidate)
        if (!snapshot) return null
        const rows = snapshot.rows.flatMap(row => toBar(row) ? [[row.symbol, row.price]] : [])
        const traded = new Set(rows.map(([symbol]) => symbol))
        return { rows, idle: snapshot.rows.map(row => row.symbol).filter(symbol => !traded.has(symbol)), empty: false }
      }))
      const stocks = days.slice(0, markets.length)
      if (stocks.every(day => day?.empty) && (!scheduledOnly || !calendar.known(candidate))) continue
      // Both stock markets must be in for the session to count as collected; ETF/ETN files may still be missing.
      if (stocks.some(day => !day || day.empty)) {
        if (!session) return { status: 'pending', session: candidate, prices }
        break
      }
      if (!session) {
        session = candidate
        sessionComplete = days.every(Boolean)
      }
      const listed = new Map()
      groups.forEach((group, index) => {
        const day = days[index]
        if (!day) return void missing.add(kindOf(group))
        const entries = [...day.rows, ...day.idle.map(symbol => [symbol, null])]
        for (const [symbol, close] of entries) {
          if (!open.has(symbol)) continue
          const found = listed.get(symbol) ?? { kinds: new Set(), close: null }
          found.kinds.add(kindOf(group))
          found.close ??= close
          listed.set(symbol, found)
        }
      })
      for (const [symbol, { kinds, close }] of listed) {
        const kind = open.get(symbol) ?? [...kinds][0]
        if (kinds.size > 1 || !kinds.has(kind)) { open.delete(symbol); continue }
        // The fund may have traded on a day its product file is missing for: no older close can stand in for that.
        if (missing.has(kind)) return { status: 'pending', session, prices }
        open.set(symbol, kind)
        if (close === null) continue
        prices.set(symbol, { close, date: candidate })
        open.delete(symbol)
      }
    }
    if (!session) return { status: 'pending', session: null, prices }
    // A symbol no file has listed may be a fund whose product file for the session has not arrived.
    if (!sessionComplete && [...open.values()].includes(null)) return { status: 'pending', session, prices }
    return { status: 'ready', session, prices }
  }

  function checkBatch(limit) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 145) throw new Error('Invalid KRX backfill configuration')
  }

  async function backfillPlan(limit = 140) {
    checkBatch(limit)
    const target = targetFor()
    const results = {}
    for (const market of markets) {
      let cachedSessions = 0, marketEmptyDays = 0, missingWeekdays = 0
      for (const date of tradingCandidates(target.date, historyClosed)) {
        const cached = await readHistory(market, date)
        if (!cached) missingWeekdays++
        else if (cached.rows.length) cachedSessions++
        else marketEmptyDays++
        if (cachedSessions === historySessions) break
      }
      results[market] = { cachedSessions, marketEmptyDays, missingWeekdays,
        targetSessions: historySessions, minimumAdditionalSessions: historySessions - cachedSessions, requestCap: limit }
    }
    return { targetDate: target.date, latestLookupMax: 16, maxRequestsPerRun: Math.min(300, 2 * limit + 16), markets: results }
  }

  let backfillPending
  async function runBackfill(limit) {
    checkBatch(limit)
    if (!key?.trim()) throw new Error('Invalid KRX backfill configuration')
    const target = targetFor()
    if (clock() < ledger.blockedUntil) throw new ProviderError(503, 'PROVIDER_RATE_LIMITED')
    const results = {}
    for (const market of markets) {
      const path = endpoint[market].trades
      states.delete(path)
      const state = scheduledOnly ? await readState(path) : await refresh(path, target)
      if (state.attempt?.date === target.date && backfillStopCodes.has(state.attempt.code)) {
        throw new ProviderError(503, state.attempt.code)
      }
      const latest = state.data
      if (!latest) throw new Error('Latest KRX trading date unavailable')
      const result = { requested: 0, sessions: 0, empty: 0, failures: [], oldest: latest.date, latest: latest.date }
      let availableSessions = 0
      for (const date of tradingCandidates(latest.date, historyClosed)) {
        if (availableSessions >= historySessions) break
        if (date === latest.date) {
          if (!(await readHistory(market, date))) await saveHistory(market, date, latest.rows)
          availableSessions++
          continue
        }
        const cached = await readHistory(market, date)
        if (cached) {
          if (cached.rows.length) {
            availableSessions++
            result.oldest = date
          }
          continue
        }
        if (result.requested >= limit) break
        result.requested++
        try {
          const rows = await request(path, date)
          await saveHistory(market, date, rows)
          if (rows.length) { result.sessions++; availableSessions++; result.oldest = date }
          else result.empty++
        } catch (error) {
          if (backfillStopCodes.has(error.code)) throw error
          result.failures.push({ date, code: error.code ?? 'KRX_UNAVAILABLE' })
        }
      }
      results[market] = { ...result, availableSessions }
    }
    return results
  }

  async function planMissing({ target, dates, selectedMarkets = markets, kinds = ['trades', 'index'], automatic = false }) {
    if (!Array.isArray(selectedMarkets) || !selectedMarkets.length ||
        !selectedMarkets.every(market => markets.includes(market)) ||
        !Array.isArray(kinds) || !kinds.length || !kinds.every(kind => ['trades', 'index'].includes(kind)) ||
        (dates !== undefined && (!Array.isArray(dates) || dates.length > 30 || !dates.every(isDay)))) {
      throw new ProviderError(400, 'KRX_INVALID_RECOVERY_PLAN')
    }
    const beforeMorning = clock() < target.recoveryStartsAt
    const candidates = [...tradingCandidates(target.today, calendar.closed)]
      .filter(date => date < target.today && calendar.known(date))
    if (!target.closed && (beforeMorning || automatic)) candidates.shift()
    const eligible = new Set(candidates)
    const requested = dates === undefined ? candidates.slice(0, recoveryLookback) : [...new Set(dates)]
    const deferredDates = requested.filter(date => !eligible.has(date))
    const saved = await readJson(recoveryFile)
    if (saved !== undefined && (!saved || typeof saved !== 'object' || Array.isArray(saved))) {
      throw new ProviderError(503, 'KRX_HISTORY_CACHE_FAILED')
    }
    const journal = Object.fromEntries(Object.entries(saved ?? {})
      .filter(([, attempt]) => Date.parse(attempt?.at) > clock() - 90 * dayMs))
    const tasks = []
    for (const market of new Set(selectedMarkets)) {
      for (const kind of new Set(kinds)) {
        const path = endpoint[market][kind]
        const state = await readSnapshot(path)
        const recorded = new Set(state.history.filter(attempt => attempt.result === 'available').map(attempt => attempt.date))
        const observed = [state.data?.date, ...recorded].filter(Boolean).sort()[0]
        let oldest = observed
        const availability = new Map()
        for (const date of requested.filter(date => eligible.has(date))) {
          if (kind === 'trades') {
            const cached = await readHistory(market, date)
            availability.set(date, Boolean(cached?.rows.length))
            if (cached?.rows.length && (!oldest || date < oldest)) oldest = date
          } else {
            const cached = await readFile(indexFile(market, date), 'utf8').then(JSON.parse).catch(() => null)
            const row = cached?.row
            availability.set(date, state.data?.date === date || state.previousData?.date === date || recorded.has(date) ||
              (row?.tradingDate === date && row.indexClass === market && row.indexName === endpoint[market].name &&
                Number.isFinite(row.price) && row.price > 0))
            if (availability.get(date) && (!oldest || date < oldest)) oldest = date
          }
        }
        for (const [date, available] of availability) {
          if (available || (dates === undefined && (!oldest || date < oldest))) continue
          const id = path + ':' + date
          const previous = [journal[id], ...state.history, state.attempt]
            .filter(attempt => attempt && (attempt === journal[id] || attempt.date === date))
            .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]
          const snapshot = [state.data, state.previousData].find(value => value?.date === date)
          const snapshotRows = kind === 'trades' ? snapshot?.rows : undefined
          const recentlyAttempted = !snapshotRows && previous && Date.parse(previous.at) > clock() - 20 * 3_600_000
          tasks.push({ market, kind, date, path, id, snapshotRows, previous,
            status: recentlyAttempted ? 'retry-pending' : 'missing' })
        }
      }
    }
    tasks.sort((a, b) => (Date.parse(a.previous?.at) || 0) - (Date.parse(b.previous?.at) || 0) ||
      a.date.localeCompare(b.date))
    return { tasks, deferredDates, journal }
  }

  async function recoverMissing({ target, dates, markets: selectedMarkets, kinds, dryRun = false, signal, automatic = false }) {
    const { tasks, deferredDates, journal } = await planMissing({
      target, dates, selectedMarkets, kinds, automatic,
    })
    const latestEligible = krxCollectionSession(target.recoveryStartsAt, calendar).date
    const batch = tasks.filter(task => task.status === 'missing').slice(0, recoveryLimit)
    const budget = dryRun ? await readLedger() : ledger
    const result = {
      dryRun, deferredDates, maxRequests: batch.filter(task => !task.snapshotRows).length,
      remainingRequests: remainingRequests(budget),
      cooldownUntil: budget.blockedUntil > clock() ? new Date(budget.blockedUntil).toISOString() : null,
      targets: tasks.map(({ market, kind, date, snapshotRows, status, previous }) =>
        ({ market, kind, date, status, needsRequest: !snapshotRows,
          lastAttempt: previous ? { at: previous.at, status: previous.status ?? previous.result, code: previous.code } : null,
        })),
      attempts: 0, outcomes: [],
    }
    if (dryRun || !batch.length) return result
    if (!key?.trim()) throw new ProviderError(503, 'KRX_NOT_CONFIGURED')
    const persist = async () => {
      if (!(await save(recoveryFile, journal))) throw new ProviderError(503, 'KRX_HISTORY_CACHE_FAILED')
    }
    for (const task of batch) {
      if (signal?.aborted) break
      const { market, kind, date, path, id, snapshotRows } = task
      if (!snapshotRows && (clock() < ledger.blockedUntil || remainingRequests() <= 0)) {
        result.stopped = 'PROVIDER_RATE_LIMITED'
        break
      }
      const outcome = { market, kind, date, at: new Date(clock()).toISOString(), status: 'retry-pending' }
      journal[id] = outcome
      await persist()
      const requests = []
      try {
        const rows = snapshotRows ?? await request(path, date, { requests })
        if (!rows.length) outcome.status = 'not-published'
        else {
          if (!automatic && !snapshotRows && date === latestEligible &&
              !(await save(recoverySnapshot(path, date), { date, rows }))) {
            throw new ProviderError(503, 'KRX_HISTORY_CACHE_FAILED')
          }
          if (kind === 'trades') await saveHistory(market, date, rows)
          else await saveIndexDay(market, date, rows)
          outcome.status = 'available'
        }
      } catch (error) {
        outcome.code = error.code ?? 'KRX_UNAVAILABLE'
        outcome.status = outcome.code === 'PROVIDER_RATE_LIMITED' ? 'rate-limited' : 'error'
        if (backfillStopCodes.has(outcome.code)) result.stopped = outcome.code
      }
      result.attempts += requests.length
      outcome.requests = requests
      result.outcomes.push(outcome)
      await persist()
      if (result.stopped) break
    }
    log({ event: 'krx-recovery', ...result })
    return result
  }

  async function overview() {
    const target = targetFor()
    const latest = await Promise.all(markets.map(market => load(endpoint[market].trades, target)))
    const snapshots = latest.map(state => [state.data, state.previousData].filter(Boolean))
    const date = snapshots[0].find(data => snapshots[1].some(other => other.date === data.date))?.date
    const datasets = latest.map((state, index) => ({ ...state, data: snapshots[index].find(data => data.date === date) }))
    const lastAttemptAt = latest.map(state => state.attempt?.at).filter(Boolean).sort().at(-1) ?? null
    if (!date || datasets.some(state => state.data?.date !== date)) {
      const reasons = datasets.map(state => metadata(state, target).reason)
      const reason = ['provider-not-configured', 'provider-error'].find(value => reasons.includes(value))
        ?? 'same-date-data-unavailable'
      return { source, tradingDate: null, collectedAt: null, reason, lastAttemptAt, usingPreviousClose: false,
        leaders: null, tiles: [], marketTiles: { KOSPI: [], KOSDAQ: [] } }
    }
    const catalogs = await Promise.all(markets.map(market => load(endpoint[market].listings, target)))
    const rows = datasets.flatMap((state, index) => {
      const market = markets[index]
      const { data, previousData } = catalogs[index]
      const current = new Map(data?.rows.map(row => [row.symbol, row]))
      const previous = new Map(previousData?.rows.map(row => [row.symbol, row]))
      const eligible = state.data.rows.filter(row => row.volume > 0)
      let mapped = 0
      let named = 0
      let sameDateNameConflicts = 0
      const result = eligible.map(trade => {
        const { symbol, name: rawName, price, changePercent, volume } = trade
        const candidate = current.get(symbol)
        const prior = previous.get(symbol)
        const listing = tradeListing(trade, date, candidate, data?.date, prior, previousData?.date)
        const name = listingDisplayName(symbol, listing, rawName)
        if (listing) mapped++
        if (data?.date === date && listing === candidate && candidate && nameText(rawName) &&
            rawName !== symbol && !tradeNameMatches(candidate, trade)) sameDateNameConflicts++
        if (name !== symbol) named++
        return { symbol, name, shortName: name, rawName, fullName: listing?.fullName, shareClass: listing?.shareClass,
          mapped: Boolean(listing), market, price, changePercent, volume, ...tradeValues(trade) }
      })
      const signature = JSON.stringify([date, state.data.collectedAt, data?.date, data?.collectedAt, previousData?.date])
      if (mappingReported.get(market) !== signature) {
        mappingReported.set(market, signature)
        log({ event: 'krx-name-mapping', market, tradingDate: date, listingDate: data?.date ?? null,
          collectedAt: state.data.collectedAt ?? null, total: eligible.length, mapped, failed: eligible.length - mapped, sameDateNameConflicts,
          mappingRate: eligible.length ? mapped / eligible.length : null, named, codeOnly: eligible.length - named })
      }
      return result
    })
    const top = (field, direction, filter = () => true) => rows.filter(filter)
      .sort((a, b) => direction * (a[field] - b[field]) || a.symbol.localeCompare(b.symbol))
    const tiles = top('marketCap', -1, row => row.marketCap > 0 && Number.isFinite(row.changePercent))
    // Market breadth and totals come from the same stock trade rows (no extra request). Only stocks that traded that day are
    // counted; the totals are the sum over listed stocks, not KRX's own market total (which also covers other products).
    const sum = values => values.every(Number.isFinite) ? values.reduce((total, value) => total + value, 0) : null
    const breadth = Object.fromEntries(markets.map(market => {
      const list = rows.filter(row => row.market === market)
      return [market, { traded: list.length,
        advances: list.filter(row => row.changePercent > 0).length, declines: list.filter(row => row.changePercent < 0).length,
        unchanged: list.filter(row => row.changePercent === 0).length,
        unknown: list.filter(row => !Number.isFinite(row.changePercent)).length,
        turnover: sum(list.map(row => row.turnover)), volume: sum(list.map(row => row.volume)) }]
    }))
    return { source, tradingDate: date, lastAttemptAt, usingPreviousClose: date < target.date, collectedAt: datasets.map(state => state.data.collectedAt).sort().at(-1),
      reason: datasets.map(state => metadata(state, target).reason).find(Boolean) ?? null,
      leaders: {
        advances: top('changePercent', -1, row => row.changePercent > 0).slice(0, 5),
        declines: top('changePercent', 1, row => row.changePercent < 0).slice(0, 5),
        volume: top('volume', -1).slice(0, 5),
        turnover: top('turnover', -1, row => row.turnover > 0).slice(0, 5),
      },
      breadth,
      tiles: tiles.slice(0, 60),
      marketTiles: Object.fromEntries(markets.map(market => [market, tiles.filter(row => row.market === market).slice(0, 60)])) }
  }

  function afterHours(target) {
    if (!scheduledOnly) return undefined
    return ['KRX', 'NXT'].map(venue => ({
      venue, status: target.closed ? 'market-closed' : !target.known ? 'calendar-unavailable' : 'provider-unavailable',
      tradingDate: target.today, scheduledCheckAt: target.afterCheckAt,
      connectionCheckedAt: afterCheck?.date === target.today ? afterCheck.at : null,
      eligibility: 'unknown', source: null, price: null, observedAt: null, collectedAt: null,
    }))
  }

  function afterCheckDue(target) {
    return scheduledOnly && !target.closed && target.known && afterCheck?.date !== target.today &&
      clock() >= Date.parse(target.afterCheckAt)
  }

  async function runCollection(signal) {
    if (signal?.aborted) return
    const target = targetFor()
    if (afterCheckDue(target)) {
      // No authorized after-hours price adapter is configured. Record only the
      // connection check, never a price observation or a provider call.
      const saved = await readFile(afterCheckFile, 'utf8').then(JSON.parse).catch(() => null)
      if (saved?.date === target.today && Number.isFinite(Date.parse(saved.at))) afterCheck = saved
      else {
        afterCheck = { date: target.today, at: new Date(clock()).toISOString() }
        await save(afterCheckFile, afterCheck)
      }
    }
    if (!key?.trim() || (scheduledOnly && (!target.canCollect || completedSlot === target.slotStart))) return
    if (clock() < ledger.blockedUntil || remainingRequests() <= 0) return
    let recoveryAllowed = true
    let etpAllowed = true
    for (const path of services) {
      if (signal?.aborted) return
      states.delete(path)
      const state = await refresh(path, target)
      // An ETF/ETN failure (e.g. a key without ETP access) must not stop stock recovery.
      if (state.attempt?.date === target.date && backfillStopCodes.has(state.attempt.code)) {
        if (etpPaths.has(path)) etpAllowed = false
        else recoveryAllowed = false
      }
      if (clock() < ledger.blockedUntil || remainingRequests() <= 0) return
    }
    if (scheduledOnly && recoveryAllowed && target.recoveryWindow && !signal?.aborted) {
      if ((await readJson(recoveryWindowFile))?.date !== target.today) {
        if (!(await save(recoveryWindowFile, { date: target.today }))) {
          throw new ProviderError(503, 'KRX_HISTORY_CACHE_FAILED')
        }
        await recoverMissing({ target, signal, automatic: true })
      }
    }
    if (scheduledOnly) completedSlot = target.slotStart
    // Opt-in gradual ETF/ETN history: one capped batch after the evening slot, only when stock recovery is healthy.
    if (scheduledOnly && etpBackfillAuto && recoveryAllowed && etpAllowed && target.slot >= 18 * 60 && !signal?.aborted) {
      await runEtpBackfill(etpSeries, { dryRun: false, internal: true, signal })
        .catch(error => log({ event: 'krx-etp-backfill', stopped: error.code ?? 'KRX_UNAVAILABLE' }))
    }
  }

  // Screener input: every share of the latest snapshot with its saved daily bars, oldest first. Reads the files only.
  // A series stops at its first missing day, suspension day or price-basis break (a move past the ±30% daily limit:
  // the saved prices are unadjusted, so bars before a split are not comparable).
  // `longSessions` reads further back keeping closes only (`older`), for the long average without holding whole bars.
  async function screenerSeries(market, sessions = 260, longSessions = 0) {
    const target = targetFor()
    const trades = await load(endpoint[market].trades, target)
    const listings = await load(endpoint[market].listings, target)
    const latest = trades.data
    if (!latest) return null
    const names = new Map(listings.data?.rows.map(row => [row.symbol, row]))
    const stocks = new Map()
    let suspended = 0, basisBreak = 0
    for (const row of latest.rows) {
      if (!toBar(row)) { suspended++; continue }
      stocks.set(row.symbol, { symbol: row.symbol, name: listingDisplayName(row.symbol, names.get(row.symbol) ?? row, row.name), open: true,
        older: [], marketCap: tradeValues(row).marketCap, shareClass: names.get(row.symbol)?.shareClass ?? '',
        bars: [{ date: latest.date, open: row.open, high: row.high, low: row.low, close: row.price, volume: row.volume, turnover: tradeValues(row).turnover ?? undefined }] })
    }
    let count = 1
    for (const date of tradingCandidates(day(Date.parse(latest.date) - dayMs), historyClosed)) {
      if (count >= Math.max(sessions, longSessions)) break
      const cached = await readHistory(market, date)
      if (cached?.rows.length === 0 && !cached.noTrades?.length && (!scheduledOnly || !calendar.known(date))) continue
      if (!cached) break
      const far = count >= sessions
      count++
      const rows = new Map(cached.rows.map(row => [row[0], row]))
      for (const stock of stocks.values()) {
        if (!stock.open) continue
        const row = rows.get(stock.symbol)
        if (!row) { stock.open = false; continue }
        const [, open, high, low, close, volume] = row
        if (Math.abs((stock.older.at(-1) ?? stock.bars.at(-1).close) / close - 1) > 0.305) { stock.open = false; if (!far) basisBreak++; continue }
        if (far) { stock.older.push(close); continue }
        stock.bars.push({ date, open, high, low, close, volume, turnover: cached.tradeData?.[stock.symbol]?.[0] ?? undefined })
      }
    }
    return { date: latest.date, suspended, basisBreak,
      stocks: [...stocks.values()].map(({ symbol, name, bars, older, marketCap, shareClass }) => ({ symbol, name, bars: bars.reverse(),
        ...(longSessions && { older: older.reverse(), marketCap, shareClass }) })) }
  }

  return {
    screenerSeries,
    // Freshness alone, from the saved state: checked often, without recalculating anything.
    async screenerStale() {
      const target = targetFor()
      const stamps = await Promise.all(markets.map(market => load(endpoint[market].trades, target)))
      return stamps.some(state => metadata(state, target).status === 'stale')
    },
    // Changes only when a newer collection is saved, so the screener is not recalculated for the same data.
    async screenerVersion() {
      const target = targetFor()
      const stamps = await Promise.all(markets.map(market => load(endpoint[market].trades, target)))
      const files = (await readdir(root).catch(() => [])).filter(file => file.startsWith('ohlcv-KOS'))
      const times = await Promise.all(files.map(file => stat(join(root, file)).then(info => info.mtimeMs, () => 0)))
      const history = files.length + ':' + times.reduce((latest, time) => Math.max(latest, time), 0)
      return [...stamps.map(state => (state.data?.date ?? '') + '@' + (state.data?.collectedAt ?? '')), history].join('|')
    },
    recentCloses,
    stockHistory(symbol) {
      const key = symbol + ':' + targetFor().date
      const saved = historyDone.get(key)
      if (saved && saved.expires > clock()) return Promise.resolve(saved.value)
      // Stocks first; a code absent from the KOSPI/KOSDAQ catalogs is looked up among ETF/ETN trades.
      if (!historyPending.has(symbol)) historyPending.set(symbol, stockHistory(symbol)
        .then(result => result ?? etpHistory(symbol)).then(result => {
          // Only an answer that reached the latest session with nothing missing behind it: a gap may be repaired
          // by a backfill or a re-read at any moment. A short history of a new listing has no stop reason.
          if (historyCacheMs > 0 && result && !result.reason && !result.stoppedReason && result.latestDate === targetFor().date) {
            historyDone.delete(key)
            historyDone.set(key, { value: result, expires: clock() + historyCacheMs })
            if (historyDone.size > 64) historyDone.delete(historyDone.keys().next().value)
          }
          return result
        }).finally(() => historyPending.delete(symbol)))
      return historyPending.get(symbol)
    },
    backfillPlan,
    backfillMissingDates({ dryRun = true, ...options } = {}) {
      const recover = () => recoverMissing({
        ...options, dryRun, target: krxCollectionSession(clock(), calendar),
      })
      return dryRun ? recover() : exclusive(recover)
    },
    etpBackfill({ dryRun = true, maxRequests, targetSessions, signal } = {}) {
      const run = () => runEtpBackfill(etpSeries, { dryRun: dryRun !== false, maxRequests, targetSessions, signal })
      return dryRun === false ? exclusive(run) : run()
    },
    indexBackfill({ dryRun = true, maxRequests, targetSessions, signal } = {}) {
      const run = () => runEtpBackfill(indexSeries, { dryRun: dryRun !== false, maxRequests, targetSessions, signal })
      return dryRun === false ? exclusive(run) : run()
    },
    indexHistory,
    closesOn,
    backfill(limit = 140) {
      checkBatch(limit)
      if (backfillPending) throw new ProviderError(503, 'KRX_BACKFILL_BUSY')
      backfillPending = exclusive(() => runBackfill(limit)).finally(() => { backfillPending = undefined })
      return backfillPending
    },
    overview,
    async indices(market) {
      const target = targetFor()
      const state = await load(endpoint[market].index, target)
      return { ...state.data?.rows[0], ...metadata(state, target) }
    },
    async cachedMarketObservation(issue, date) {
      const config = endpoint[issue.market]
      if (!config || (date !== undefined && !isDay(date))) return null
      const [catalog, trades] = await Promise.all([readState(config.listings), readState(config.trades)])
      const listingData = [catalog.data, catalog.previousData].find(data => data?.date === issue.asOf)
      // Use only retained KRX snapshots. OHLCV archives can also contain imported rows.
      const tradeData = date === undefined ? trades.data :
        [trades.data, trades.previousData].find(snapshot => snapshot && snapshot.date <= date)
      const tradingDate = tradeData?.date
      if (!listingData || !isDay(tradingDate) || tradingDate < issue.asOf) return null
      const listing = listingData.rows.find(row => row.symbol === issue.symbol && row.isin === issue.isin &&
        row.shareClass === issue.shareClass)
      if (!listing) return null
      if (listingData.date < tradingDate && catalog.data?.date > tradingDate &&
          catalog.data.rows.some(row => row.symbol === issue.symbol &&
            (!isDay(row.listedOn) || row.listedOn <= tradingDate) &&
            (row.isin !== listing.isin || row.shareClass !== listing.shareClass || row.listedOn !== listing.listedOn))) {
        return null
      }
      const trade = tradeData.rows.find(row => row.symbol === issue.symbol)
      if (!trade || trade.tradingDate !== tradingDate ||
          tradeListing(trade, tradingDate, listing, listingData.date, undefined, undefined) !== listing) return null
      return { symbol: issue.symbol, market: issue.market, isin: issue.isin, shareClass: issue.shareClass,
        tradingDate, close: trade.price, ...tradeValues(trade),
        listedSharesVerified: validTradeValue(trade.listedShares), source }
    },
    // Every cached listing with its same-date trade row's listed shares. Read-only; used to build issuer candidates.
    async listIssues() {
      const out = []
      for (const market of markets) {
        const [catalog, trades] = await Promise.all([readState(endpoint[market].listings), readState(endpoint[market].trades)])
        const listing = catalog.data
        if (!listing || !isDay(listing.date)) continue
        const byCode = new Map((trades.data?.rows ?? []).map(row => [row.symbol, row]))
        for (const row of listing.rows) {
          const trade = byCode.get(row.symbol)
          out.push({ market, symbol: row.symbol, isin: row.isin ?? null, shareClass: row.shareClass || null,
            name: listingDisplayName(row.symbol, row), asOf: listing.date,
            listedShares: trade && trades.data.date >= listing.date && validTradeValue(trade.listedShares) ? trade.listedShares : null,
            // Same trade row and date rule as listedShares; used only to order background work, never displayed from here.
            marketCap: trade && trades.data.date >= listing.date && validTradeValue(trade.marketCap) ? trade.marketCap : null })
        }
      }
      return out
    },
    async cachedIssue(symbol, date) {
      if (date !== undefined && !isDay(date)) return null
      const matches = (await Promise.all(markets.map(async market => {
        const state = await readState(endpoint[market].listings)
        const data = date === undefined ? state.data :
          [state.data, state.previousData].find(snapshot => snapshot && snapshot.date <= date)
        const row = data?.rows.find(item => item.symbol === symbol)
        if (!row) return null
        return { symbol, market, name: listingDisplayName(symbol, row),
          isin: /^KR[A-Z0-9]{10}$/.test(row.isin ?? '') ? row.isin : null,
          shareClass: row.shareClass || null, asOf: data.date }
      }))).filter(Boolean)
      return matches.length === 1 ? matches[0] : null
    },
    // 'ETF' | 'ETN' when the latest saved ETP snapshot lists the code, else null. Reads saved state only (no KRX call);
    // used to keep funds out of the DART company collection queue.
    async productOf(symbol) {
      for (const product of krxProducts) {
        if ((await readState(etpEndpoint[product])).data?.rows.some(row => row.symbol === symbol)) return product
      }
      return null
    },
    // Names of ETF/ETN codes from the latest saved ETP snapshots (no KRX call). Codes not listed there are left out.
    async savedProductNames(symbols) {
      const wanted = new Set(symbols)
      const names = new Map()
      for (const product of krxProducts) {
        for (const row of (await readState(etpEndpoint[product])).data?.rows ?? []) {
          if (wanted.has(row.symbol) && !names.has(row.symbol) && typeof row.name === 'string' && row.name)
            names.set(row.symbol, { name: row.name, market: product })
        }
      }
      return names
    },
    async stocks({ market, q, symbol, symbols }) {
      if (etpEndpoint[market]) return etpList(market, { q, symbol, symbols })
      const target = targetFor()
      const config = endpoint[market]
      const listings = await load(config.listings, target)
      const trades = await load(config.trades, target)
      const byCode = new Map(trades.data?.rows.map(row => [row.symbol, row]))
      const current = new Map(listings.data?.rows.map(row => [row.symbol, row]))
      const previous = new Map(listings.previousData?.rows.map(row => [row.symbol, row]))
      const term = q?.trim().normalize('NFC').toLowerCase()
      const requested = symbols ?? (symbol ? [symbol] : [...new Set([...current.keys(), ...byCode.keys()])])
      const matches = requested.flatMap(code => {
        const master = current.get(code)
        const { listing, quote } = stockObservation(market, master, byCode.get(code), listings,
          previous.get(code), trades.data?.date)
        if (!listing || (term && ![code, listing.name, listing.fullName, listing.englishName,
          master?.name, master?.fullName].some(value => nameText(value).normalize('NFC').toLowerCase().includes(term)))) return []
        return [{ ...listing, name: listingDisplayName(code, listing, quote?.name), quote }]
      })
      if (term) matches.sort((a, b) => Number(b.symbol === term.toUpperCase()) - Number(a.symbol === term.toUpperCase()))
      return { market, listings: metadata(listings, target),
        trades: { ...metadata(trades, target), tradingDate: trades.data?.date ?? null },
        afterHours: afterHours(target),
        listingDate: listings.data?.date ?? null, items: matches.slice(0, 20) }
    },
    // Status entries rebuilt from the saved snapshots. Reads files only: no upstream call, no write.
    async cachedCollection() {
      const target = targetFor()
      const previousTradingDate = tradingCandidates(day(Date.parse(target.date) - dayMs), historyClosed).next().value
      const entries = []
      for (const path of services) {
        const { data, attempt } = await readSnapshot(path)
        // An endpoint that was tried and never got data stays in the replay, or the rest would read as healthy.
        if (!data && !attempt) continue
        const current = data?.date >= target.date
        const failed = !current && attempt?.result === 'error'
        entries.push({ event: 'krx-collection', endpoint: path, at: attempt?.at ?? data.collectedAt,
          result: current ? 'available' : failed ? 'error' : 'empty', code: failed ? attempt.code : undefined,
          latestDate: data?.date ?? null, collectedAt: data?.collectedAt ?? null,
          pendingPublication: !current && !failed && !target.recoveryWindow && data?.date === previousTradingDate &&
            attempt?.date === target.date })
      }
      return entries
    },
    async collect(signal) {
      const target = targetFor()
      if (scheduledOnly && !afterCheckDue(target) &&
          (!key?.trim() || !target.canCollect || completedSlot === target.slotStart)) return
      collection ??= exclusive(() => runCollection(signal)).catch(error => {
        if (error.code !== 'KRX_BACKFILL_BUSY') throw error
      }).finally(() => { collection = undefined })
      return collection
    },
  }
}
