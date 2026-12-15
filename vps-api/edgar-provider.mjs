// SEC EDGAR filings (official, public-domain data). Fair-access rules: declare a contact in the
// User-Agent (operator-supplied via SEC_USER_AGENT), stay well under 10 requests/second, cache results.
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ProviderError } from './public-provider.mjs'

const tickerPattern = /^[A-Z][A-Z0-9]{0,9}(?:-[A-Z0-9]{1,5})?$/
const forms = new Set(['10-K', '10-Q', '8-K', '20-F', '40-F', '6-K', '4', 'DEF 14A', 'S-1', '10-K/A', '10-Q/A', '8-K/A'])
const formTitles = { '10-K': 'Annual report', '10-Q': 'Quarterly report', '8-K': 'Current report', '20-F': 'Annual report (foreign issuer)',
  '40-F': 'Annual report (Canadian issuer)', '6-K': 'Report of foreign issuer', '4': 'Statement of changes in beneficial ownership',
  'DEF 14A': 'Proxy statement', 'S-1': 'Registration statement' }
const maxBytes = 8 * 1024 * 1024

export function configureSec({ userAgent = process.env.SEC_USER_AGENT, stateFile = process.env.SEC_COOLDOWN_FILE } = {}) {
  // SEC requires an identifying contact. Without operator configuration the provider stays disabled.
  return userAgent && /\S+@\S+|https?:\/\//.test(userAgent) ? createSecProvider({ userAgent, stateFile }) : undefined
}

// SEC fair access: above 10 requests/second SEC blocks the client for a while (HTTP 429, or 403 with a "Request Rate
// Threshold Exceeded" page). After any such answer this provider makes NO further SEC request until the cool-down ends,
// and answers from the last good data when it has some. It never retries faster to "get through".
const cooldownMs = { rate: 10 * 60_000, denied: 30 * 60_000 }
const staleMs = 7 * 24 * 3_600_000
const retryable = new Set(['SEC_RATE_LIMITED', 'SEC_ACCESS_DENIED', 'SEC_CONNECTION_ERROR', 'SEC_UNAVAILABLE', 'SEC_INVALID_JSON', 'SEC_RESPONSE_TOO_LARGE'])

// The cool-down must survive a restart: SEC's block is per IP and outlives the process, and every deploy used to forget it and
// ask SEC again at once. Only {until, code} is stored (no request data); an unreadable or expired file means "not blocked".
function loadBlocked(file, clock) {
  const none = { until: 0, code: '' }
  if (!file) return none
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    return Number.isFinite(saved?.until) && saved.until > clock() && saved.until - clock() <= 3_600_000
      && (saved.code === 'SEC_RATE_LIMITED' || saved.code === 'SEC_ACCESS_DENIED') ? { until: saved.until, code: saved.code } : none
  } catch { return none }
}

function saveBlocked(file, blocked) {
  if (!file) return
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file + '.tmp', JSON.stringify(blocked), { mode: 0o640 })
    renameSync(file + '.tmp', file)
  } catch { /* best effort: the in-memory cool-down still applies */ }
}

// Last good answers, kept beside the cool-down file so a restart during a block still has something to show and does not
// ask SEC again for what it already has. Only public SEC data; the oldest files are removed beyond `maxSaved`.
const maxSaved = 40
function diskStore(stateFile) {
  if (!stateFile) return { load: () => undefined, save: () => {} }
  const dir = join(dirname(stateFile), 'cache')
  const fileOf = key => join(dir, key.replace(':', '-') + '.json')
  return {
    load(key) {
      try {
        const saved = JSON.parse(readFileSync(fileOf(key), 'utf8'))
        return Number.isFinite(saved?.at) && saved.value !== undefined ? saved : undefined
      } catch { return undefined }
    },
    save(key, value, at) {
      try {
        mkdirSync(dir, { recursive: true })
        writeFileSync(fileOf(key) + '.tmp', JSON.stringify({ at, value }), { mode: 0o640 })
        renameSync(fileOf(key) + '.tmp', fileOf(key))
        const names = readdirSync(dir)
        if (names.length <= maxSaved) return
        const byAge = names.map(name => ({ name, time: statSync(join(dir, name)).mtimeMs })).sort((a, b) => a.time - b.time)
        for (const { name } of byAge.slice(0, names.length - maxSaved)) unlinkSync(join(dir, name))
      } catch { /* best effort: the memory cache still applies */ }
    },
  }
}

// 500 ms gap = at most 2 requests/second, well under SEC's 10/s fair-access limit (this app needs only a few calls per page).
export function createSecProvider({ userAgent, fetchImpl = fetch, clock = Date.now, minGapMs = 500, stateFile }) {
  const cache = new Map()
  const stale = new Map() // last good value per key, served only when SEC cannot be asked or fails
  let blocked = loadBlocked(stateFile, clock)
  const disk = diskStore(stateFile)
  let last = 0
  let chain = Promise.resolve()
  // One SEC request at a time, at least minGapMs apart. A failed task must not stop the queue or swallow the next task.
  const throttled = task => {
    const run = chain.then(async () => {
      const wait = last + minGapMs - clock()
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
      last = clock()
      return task()
    })
    chain = run.catch(() => undefined)
    return run
  }

  function limited(code) {
    const error = new ProviderError(503, code)
    error.retryAfter = Math.max(1, Math.ceil((blocked.until - clock()) / 1000))
    return error
  }

  async function getJson(url) {
    if (blocked.until > clock()) throw limited(blocked.code) // cool-down: SEC is not contacted at all
    const response = await fetchImpl(url, { headers: { 'User-Agent': userAgent, Accept: 'application/json' }, signal: AbortSignal.timeout(8000), redirect: 'error' })
      .catch(() => { throw new ProviderError(503, 'SEC_CONNECTION_ERROR') })
    if (response.status === 429 || response.status === 403) {
      const page = response.status === 403 ? await response.text().catch(() => '') : ''
      const code = response.status === 429 || /rate|threshold|too many/i.test(page.slice(0, 2000)) ? 'SEC_RATE_LIMITED' : 'SEC_ACCESS_DENIED'
      const header = Number.parseInt(response.headers?.get?.('retry-after') ?? '', 10)
      const wait = Number.isFinite(header) && header > 0 ? header * 1000 : code === 'SEC_RATE_LIMITED' ? cooldownMs.rate : cooldownMs.denied
      blocked = { until: clock() + Math.min(wait, 3_600_000), code }
      saveBlocked(stateFile, blocked)
      throw limited(code)
    }
    if (!response.ok) throw new ProviderError(response.status === 404 ? 404 : 503, response.status === 404 ? 'SEC_NOT_FOUND' : 'SEC_UNAVAILABLE')
    const text = await response.text()
    if (text.length > maxBytes) throw new ProviderError(503, 'SEC_RESPONSE_TOO_LARGE')
    try { return JSON.parse(text) } catch { throw new ProviderError(503, 'SEC_INVALID_JSON') }
  }
  const remember = (key, ttl, loader, annotate = value => value) => {
    const hit = cache.get(key)
    if (hit && hit.expires > clock()) return hit.value
    const keep = (result, at) => {
      stale.delete(key)
      stale.set(key, { value: result, at, until: at + staleMs })
      if (stale.size > 32) stale.delete(stale.keys().next().value)
    }
    const saved = stale.has(key) ? undefined : disk.load(key)
    if (saved) {
      keep(saved.value, saved.at)
      // Still inside its normal lifetime (read before a restart): SEC is not asked for it again.
      if (saved.at + ttl > clock()) {
        const found = Promise.resolve(saved.value)
        cache.set(key, { value: found, expires: saved.at + ttl })
        return found
      }
    }
    const value = loader().then(result => {
      keep(result, clock())
      disk.save(key, result, clock())
      return result
    }, error => {
      if (cache.get(key)?.value === value) cache.delete(key) // a failure is never cached as a result
      const fallback = stale.get(key)
      // An older answer is returned only as such: it keeps its own collection time and says why it is old.
      if (retryable.has(error?.code) && fallback && fallback.until > clock()) return annotate(fallback.value, { at: fallback.at, reason: error.code })
      throw error
    })
    if (cache.size >= 256) cache.delete(cache.keys().next().value)
    cache.set(key, { value, expires: clock() + ttl })
    return value
  }

  async function cikFor(symbol) {
    // Not kept in a variable: a failed load must not stay a permanent failure for every later request.
    const map = await remember('tickers', 24 * 3_600_000, () => throttled(() => getJson('https://www.sec.gov/files/company_tickers.json')))
    // SEC lists share classes with a dash (BRK-B), matching the app's ticker format.
    const entry = Object.values(map).find(item => item?.ticker === symbol)
    return entry && Number.isSafeInteger(entry.cik_str) ? { cik: entry.cik_str, name: String(entry.title ?? symbol) } : null
  }

  return {
    async companyFacts(symbol) {
      if (!tickerPattern.test(symbol)) throw new ProviderError(400, 'INVALID_US_TICKER')
      return remember('facts:' + symbol, 6 * 3_600_000, async () => {
        const company = await cikFor(symbol)
        if (!company) throw new ProviderError(404, 'SEC_ISSUER_NOT_FOUND')
        return throttled(() => getJson(`https://data.sec.gov/api/xbrl/companyfacts/CIK${String(company.cik).padStart(10, '0')}.json`))
      }, (facts, info) => ({ ...facts, staleSince: new Date(info.at).toISOString(), staleReason: info.reason }))
    },
    // The issuer's SIC code from the submissions index; null when SEC lists no such ticker or no code (funds).
    async industry(symbol) {
      if (!tickerPattern.test(symbol)) throw new ProviderError(400, 'INVALID_US_TICKER')
      return remember('industry:' + symbol, 7 * 24 * 3_600_000, async () => {
        const company = await cikFor(symbol)
        if (!company) return null
        const submissions = await throttled(() => getJson(`https://data.sec.gov/submissions/CIK${String(company.cik).padStart(10, '0')}.json`))
        const code = String(submissions?.sic ?? '')
        return /^\d{4}$/.test(code) ? { code, name: typeof submissions.sicDescription === 'string' ? submissions.sicDescription.slice(0, 80) : null } : null
      })
    },
    async filings(symbol) {
      if (!tickerPattern.test(symbol)) throw new ProviderError(400, 'INVALID_US_TICKER')
      return remember('filings:' + symbol, 10 * 60_000, async () => {
        const company = await cikFor(symbol)
        if (!company) throw new ProviderError(404, 'SEC_ISSUER_NOT_FOUND')
        const padded = String(company.cik).padStart(10, '0')
        const submissions = await throttled(() => getJson(`https://data.sec.gov/submissions/CIK${padded}.json`))
        const recent = submissions?.filings?.recent
        if (!recent || !Array.isArray(recent.form)) throw new ProviderError(503, 'SEC_INVALID_RESPONSE')
        const filings = []
        for (let index = 0; index < recent.form.length && filings.length < 20; index++) {
          const form = recent.form[index]
          const accession = recent.accessionNumber?.[index]
          const filedAt = recent.filingDate?.[index]
          const document = recent.primaryDocument?.[index]
          if (!forms.has(form) || !/^\d{10}-\d{2}-\d{6}$/.test(accession ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(filedAt ?? '')
            || !/^[\w.-]+$/.test(document ?? '')) continue
          const description = typeof recent.primaryDocDescription?.[index] === 'string' ? recent.primaryDocDescription[index].slice(0, 120) : ''
          filings.push({ id: accession, form, title: description || formTitles[form.replace('/A', '')] || form, filedAt,
            url: `https://www.sec.gov/Archives/edgar/data/${company.cik}/${accession.replaceAll('-', '')}/${document}` })
        }
        return { symbol, source: 'SEC EDGAR', collectedAt: new Date(clock()).toISOString(), issuer: company.name, filings,
          // SEC does not publish earnings calendars; the field stays null rather than guessing.
          nextEarnings: null }
      }, (filings, info) => ({ ...filings, stale: true, staleReason: info.reason }))
    },
  }
}
