import { fileURLToPath } from 'node:url'
import { createDartFinancialCollector } from './dart-financials-provider.mjs'
import { createFilingState, createFilingWatcher } from './dart-filing-watch-provider.mjs'
import { createCollectionQueue, createPersistentBudget, storeIn } from './dart-collection-queue-provider.mjs'
import { unzipSync } from 'fflate'
import { XMLParser } from 'fast-xml-parser'
import { createMarketCache, MarketError } from './market-cache.mjs'
import { invalidResponse, isDay, providerClient, ProviderError, withHealthMetadata } from './public-provider.mjs'

const source = { name: '금융감독원 OPEN DART', url: 'https://opendart.fss.or.kr/' }
export const dartPeriods = { annual: '11011', q1: '11013', half: '11012', q3: '11014' }
const metrics = {
  '매출액': 'revenue', '영업수익': 'revenue', '영업이익': 'operatingIncome',
  '영업이익(손실)': 'operatingIncome', '당기순이익': 'netIncome', '당기순이익(손실)': 'netIncome',
}
const parser = new XMLParser({ parseTagValue: false, isArray: name => name === 'list' })

function companiesFrom(archive) {
  try {
    const file = unzipSync(archive, { filter: entry => entry.name === 'CORPCODE.xml' && entry.originalSize <= 40 * 1024 * 1024 })
    if (!file['CORPCODE.xml']) throw invalidResponse()
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(file['CORPCODE.xml'])
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw invalidResponse()
    const rows = parser.parse(xml)?.result?.list
    if (!Array.isArray(rows) || !rows.length) throw invalidResponse()
    return rows.flatMap(row => {
      if (typeof row?.stock_code !== 'string') throw invalidResponse()
      if (!row.stock_code.trim()) return []
      if (!/^[0-9A-Z]{6}$/.test(row.stock_code) || typeof row.corp_code !== 'string'
        || !/^\d{8}$/.test(row.corp_code) || typeof row.corp_name !== 'string' || !row.corp_name.trim()) throw invalidResponse()
      return [{ id: row.corp_code, ticker: row.stock_code, name: row.corp_name }]
    })
  } catch {
    throw invalidResponse()
  }
}

function checkedRows(response) {
  if (response?.status === '013') return []
  if (['020', '800'].includes(response?.status)) throw new ProviderError(503, 'DART_PROVIDER_LIMITED')
  if (typeof response?.status !== 'string') throw invalidResponse()
  if (response.status !== '000') throw new ProviderError(502, 'DART_PROVIDER_ERROR')
  if (!Array.isArray(response.list)) throw invalidResponse()
  return response.list
}

const filingUrl = id => `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${id}`
function displayDate(date) {
  return typeof date === 'string' && /^\d{8}$/.test(date) ? date.replace(/^(....)(..)(..)$/, '$1-$2-$3') : ''
}

function filingsFrom(rows, corpCode) {
  const filings = new Map()
  for (const row of rows) {
    const filedAt = displayDate(row?.rcept_dt)
    if (row?.corp_code !== corpCode || typeof row.rcept_no !== 'string' || !/^\d{14}$/.test(row.rcept_no)
      || !isDay(filedAt) || typeof row.report_nm !== 'string') throw invalidResponse()
    const id = row.rcept_no
    filings.set(id, { id, title: row.report_nm, filedAt, amended: /정정/.test(row.report_nm), url: filingUrl(id) })
  }
  return [...filings.values()].sort((a, b) => b.filedAt.localeCompare(a.filedAt) || b.id.localeCompare(a.id)).slice(0, 20)
}

function financialsFrom(rows, year, period, company) {
  const selected = new Map()
  const conflicts = new Set()
  for (const row of rows) {
    if (row?.stock_code !== company.ticker || (row.corp_code != null && row.corp_code !== company.id)
      || row.bsns_year !== year || row.reprt_code !== dartPeriods[period]) throw invalidResponse()
    if (row.sj_div !== 'IS' || !Object.hasOwn(metrics, row.account_nm)) continue
    const statement = { CFS: 'consolidated', OFS: 'separate' }[row.fs_div]
    if (!statement || !/^\d{14}$/.test(row.rcept_no ?? '')) throw invalidResponse()
    const raw = period === 'annual' ? row.thstrm_amount : (row.thstrm_add_amount || (period === 'q1' ? row.thstrm_amount : null))
    if (typeof raw !== 'string' || !/^-?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw)) continue
    if (typeof row.currency !== 'string' || !/^[A-Z]{3}$/.test(row.currency)) throw invalidResponse()
    const metric = metrics[row.account_nm]
    const date = typeof row.thstrm_dt === 'string'
      ? row.thstrm_dt.match(/\d{4}\.\d{2}\.\d{2}/g)?.at(-1)?.replaceAll('.', '-')
      : undefined
    const id = `${statement}/${metric}`
    const item = { metric, unit: row.currency, value: raw.replaceAll(',', ''), statement, year, period,
      basis: period === 'annual' ? 'annual' : 'year-to-date',
      ...(isDay(date) && { end: date }),
      filingId: row.rcept_no, url: filingUrl(row.rcept_no) }
    const existing = selected.get(id)
    if (!existing || existing.filingId < item.filingId) {
      selected.set(id, item)
      conflicts.delete(id)
    } else if (existing.filingId === item.filingId && (existing.value !== item.value || existing.unit !== item.unit)) {
      conflicts.add(id)
    }
  }
  return [...selected].filter(([id]) => !conflicts.has(id)).map(([, row]) => row)
}

export function createDartProvider({
  key = process.env.DART_API_KEY, fetchImpl = fetch, clock = Date.now, issueFor, listIssues, financialCollectionEnabled = true,
  autoFillPerDay = Math.min(Math.max(Math.trunc(Number(process.env.DART_AUTO_FILL_PER_DAY)) || 0, 0), 50),
  // Optional ceiling on the fill target: only the N largest common stocks (0 = no ceiling). Tracking every listed company
  // would re-collect thousands of issuers in each periodic-report deadline week.
  autoFillTop = Math.max(Math.trunc(Number(process.env.DART_AUTO_FILL_TOP)) || 0, 0),
  scanDelayMs = 5 * 60_000, scanIntervalMs = 12 * 3_600_000,
  financialRoot = process.env.DART_FINANCIAL_CACHE_DIR || fileURLToPath(new URL('.dart-cache/', import.meta.url)),
} = {}) {
  // Catalog and JSON requests share one limiter. Only the parsed catalog is cached in memory.
  const get = providerClient(fetchImpl, 1000, { queue: true, binary: true, maxBytes: 8 * 1024 * 1024, dailyLimit: 2000, timeoutMs: 3500 })
  // Last good filings per company, served with their own time when a later read fails. Memory only.
  const lastFilings = new Map()
  const filingsCache = createMarketCache({ maxEntries: 32, maxBytes: 384 * 1024, maxPending: 4, timeoutMs: 6000, wallClock: clock })
  const request = (path, params, timeoutMs, observeResponse) => get(`https://opendart.fss.or.kr/api/${path}?${new URLSearchParams({
      crtfc_key: key.trim(), ...params,
  })}`, {}, timeoutMs, observeResponse)
  function json(body) {
    try { return JSON.parse(body.toString('utf8')) } catch { throw invalidResponse() }
  }
  let catalog
  let catalogExpires = -Infinity
  let pendingCatalog
  let catalogRetryAt = 0
  let budget
  async function loadCatalog() {
    budget?.observe('company-catalog')
    const archive = await request('corpCode.xml', {}, 7500)
    if (archive.length < 2 || archive.readUInt16LE(0) !== 0x4b50) {
      const body = archive.toString('utf8').trim()
      if (/^<\?xml|^<result>/.test(body) && !/<!DOCTYPE|<!ENTITY/i.test(body)) {
        checkedRows(parser.parse(body)?.result)
      } else {
        checkedRows(json(archive))
      }
      throw invalidResponse()
    }
    catalog = companiesFrom(archive)
    catalogExpires = clock() + 60 * 60_000
    return catalog
  }
  async function readRows(load) {
    try {
      return { rows: await load() }
    } catch (error) {
      if (error instanceof MarketError) return { rows: [], error: new ProviderError(error.statusCode, 'DART_FILINGS_UNAVAILABLE') }
      if (!(error instanceof ProviderError)) throw error
      return { rows: [], error }
    }
  }
  async function readCatalog() {
    if (!key?.trim()) throw new ProviderError(503, 'DART_CONFIGURATION_MISSING')
    if (!catalog) {
      pendingCatalog ??= loadCatalog().finally(() => { pendingCatalog = undefined })
      return pendingCatalog
    }
    // Stale-while-revalidate: the company catalog (a multi-megabyte archive behind the shared 1 request/s limiter) is
    // refreshed in the background once it is an hour old, so no member request ever waits for the download. A failed refresh
    // keeps the previous catalog and is retried after a pause.
    if (clock() >= catalogExpires && clock() >= catalogRetryAt) {
      pendingCatalog ??= loadCatalog().catch(() => { catalogRetryAt = clock() + 60_000 }).finally(() => { pendingCatalog = undefined })
    }
    return catalog
  }

  // The shared client runs two requests at a time and refuses a third at once. A member's filing lookup waits a moment
  // for a slot instead of failing because collection or another lookup is running; no extra request reaches DART.
  async function requestWhenFree(path, params, signal) {
    for (let attempt = 0; ; attempt++) {
      try { return await request(path, params) } catch (error) {
        if (error?.code !== 'PROVIDER_BUSY' || attempt >= 8 || signal?.aborted) throw error
        await new Promise(resolve => setTimeout(resolve, 400))
      }
    }
  }

  async function requestRows(path, params) {
    let httpStatus
    try {
      return checkedRows(json(await request(path, params, undefined, status => { httpStatus = status })))
    } catch (error) {
      if ([500, 502, 503, 504].includes(httpStatus) && error.code === 'PROVIDER_UNAVAILABLE')
        throw new ProviderError(503, 'DART_UPSTREAM_TRANSIENT')
      throw error
    }
  }

  const query = async ({ q, corpCode, year, period, page }) => {
    const catalogCached = catalog !== undefined
    const companies = await readCatalog()
    if (corpCode) budget?.observe('disclosure-lookup')
    if (!corpCode) {
      const term = q.trim().toUpperCase()
      const matches = companies.filter(company => company.ticker === term || company.id === term
        || company.name.toUpperCase().includes(term))
        .sort((a, b) => Number(b.ticker === term || b.id === term) - Number(a.ticker === term || a.id === term))
      const offset = page === undefined ? 0 : (page - 1) * 10
      return withHealthMetadata({ source, total: matches.length, companies: matches.slice(offset, offset + (page === undefined ? 20 : 10)) },
        { usedCache: catalogCached, attempted: !catalogCached })
    }
    const company = companies.find(item => item.id === corpCode)
    if (!company) throw new ProviderError(404, 'COMPANY_NOT_FOUND')
    const compact = time => new Date(time).toISOString().slice(0, 10).replaceAll('-', '')
    const now = clock() + 9 * 60 * 60_000
    const end = compact(now)
    let filingsCached = false
    const filings = await readRows(async () => {
      const result = await filingsCache.get(`${corpCode}:${end}`, { ttlMs: 5 * 60_000, staleAfterMs: 0 }, async signal => ({
        asOf: new Date(clock()).toISOString(),
        data: filingsFrom(checkedRows(json(await requestWhenFree('list.json', {
          corp_code: corpCode, bgn_de: compact(now - 90 * 86_400_000), end_de: end,
          last_reprt_at: 'N', sort: 'date', sort_mth: 'desc', page_count: '30',
        }, signal))), corpCode),
      }))
      filingsCached = result.cacheHit
      const rows = JSON.parse(result.body)
      lastFilings.delete(corpCode)
      lastFilings.set(corpCode, { rows, asOf: result.asOf ?? result.storedAt })
      if (lastFilings.size > 64) lastFilings.delete(lastFilings.keys().next().value)
      return rows
    })
    const kept = filings.error ? lastFilings.get(corpCode) : undefined
    const financials = year ? await readRows(async () => financialsFrom(checkedRows(json(await request('fnlttSinglAcnt.json', {
      corp_code: corpCode, bsns_year: year, reprt_code: dartPeriods[period],
    }))), year, period, company)) : { rows: [] }
    if (filings.error && !kept && (!year || financials.error)) throw filings.error
    return withHealthMetadata({ source, company, filings: kept?.rows ?? filings.rows, financials: financials.rows,
      ...(kept && { filingsAsOf: kept.asOf }),
      ...(filings.error && { filingsError: filings.error.code }),
      ...(financials.error && { financialsError: financials.error.code }) },
    { usedCache: catalogCached || filingsCached, attempted: !catalogCached || !filingsCached || Boolean(year) })
  }
  query.catalogCompanies = async () => readCatalog()
  // Loads the catalog ahead of the first request (failures are ignored: the first request then loads it as before).
  query.warm = () => key?.trim() ? readCatalog().then(() => undefined, () => undefined) : Promise.resolve()
  if (issueFor) {
    // Project-internal budget (default 100 requests/day). It is separate from the provider's own official limit and survives restarts.
    const stores = financialCollectionEnabled ? storeIn(financialRoot) : null
    budget = stores && createPersistentBudget({ limit: Number(process.env.DART_FINANCIAL_DAILY_BUDGET) > 0 ? Math.min(Number(process.env.DART_FINANCIAL_DAILY_BUDGET), 1000) : 100,
      store: stores.budget, clock, onError: error => console.warn(JSON.stringify({ event: 'dart-budget-persist-error', osCode: error?.code ?? 'UNKNOWN' })) })
    const requestCompany = async corpCode => {
      const body = json(await request('company.json', { corp_code: corpCode }))
      if (body?.status !== '000') throw new ProviderError(502, 'DART_PROVIDER_ERROR')
      return body
    }
    const filings = createFilingState({ store: stores?.filings, clock,
      onError: error => console.warn(JSON.stringify({ event: 'dart-filing-state-persist-error', osCode: error?.code ?? 'UNKNOWN' })) })
    // Binary download (XBRL ZIP). A JSON body instead of a ZIP is a provider status: 013 means no file for the receipt.
    const requestFile = async (path, params) => {
      const body = await request(path, params, 15_000)
      if (body.length >= 4 && body.readUInt32LE(0) === 0x04034b50) return body
      const rows = checkedRows(json(body))
      if (rows.length === 0) return null
      throw invalidResponse()
    }
    const financials = createDartFinancialCollector({
      root: financialRoot, issueFor, catalog: readCatalog, requestRows, requestFile, requestCompany, budget, clock, source, filings,
    })
    query.readCachedFinancials = financials.readCached
    if (financialCollectionEnabled) {
      query.collectFinancials = financials
      query.collectionQueue = createCollectionQueue({ collect: financials, store: stores.queue, budget, clock,
        onEvent: entry => console.warn(JSON.stringify({ ...entry, event: 'dart-' + entry.event })) })
      const queue = query.collectionQueue
      const requestPage = async params => {
        if (!key?.trim()) throw new ProviderError(503, 'DART_CONFIGURATION_MISSING')
        if (!budget.take(clock(), 'filing-scan')) throw new ProviderError(503, 'DART_FINANCIAL_BUDGET_EXHAUSTED')
        const body = json(await request('list.json', params))
        const rows = checkedRows(body)
        return { rows, totalPage: Number(body.total_page) || 1 }
      }
      const watcher = createFilingWatcher({ state: filings, tracked: financials.tracked, requestPage, clock,
        enqueue: symbol => queue.enqueue(symbol, 'viewed', { force: true }),
        onEvent: entry => console.warn(JSON.stringify({ event: 'dart-' + entry.event })) })
      // Optional slow fill of other common stocks. Off unless configured, and only while half the budget is unused.
      let filledOn, filled = 0
      async function fill() {
        if (!autoFillPerDay || !listIssues) return
        const today = new Date(clock() + 9 * 3_600_000).toISOString().slice(0, 10)
        if (filledOn !== today) { filledOn = today; filled = 0 }
        // Largest companies first (latest KRX market cap); issues without a market cap go last in listing order.
        const issues = [...await listIssues()].map((issue, index) => ({ issue, index }))
          .sort((a, b) => (b.issue.marketCap ?? -1) - (a.issue.marketCap ?? -1) || a.index - b.index).map(entry => entry.issue)
          .filter(issue => issue.shareClass === '보통주')
        for (const issue of autoFillTop ? issues.slice(0, autoFillTop) : issues) {
          if (filled >= autoFillPerDay || budget.status().remaining <= budget.status().limit / 2) break
          if (issue.shareClass !== '보통주' || queue.has(issue.symbol)) continue
          if (queue.enqueue(issue.symbol, 'other').accepted) filled++
        }
      }
      const check = async () => {
        try { await watcher.run(); await fill() } catch (error) {
          console.warn(JSON.stringify({ event: 'dart-filing-scan-failed', code: typeof error?.code === 'string' ? error.code : 'UNKNOWN' }))
        }
      }
      let first, repeat
      query.checkFilings = check
      query.filingStatus = () => filings.status()
      query.startCollection = async () => {
        await budget.restore(); await filings.load(); await queue.start()
        first = setTimeout(check, scanDelayMs); repeat = setInterval(check, scanIntervalMs)
        first.unref?.(); repeat.unref?.()
      }
      query.stopCollection = async () => { clearTimeout(first); clearInterval(repeat); await queue.stop() }
    }
  }
  return query
}
