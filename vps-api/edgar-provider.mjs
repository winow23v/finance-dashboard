// SEC EDGAR filings (official, public-domain data). Fair-access rules: declare a contact in the
// User-Agent (operator-supplied via SEC_USER_AGENT), stay well under 10 requests/second, cache results.
import { ProviderError } from './public-provider.mjs'

const tickerPattern = /^[A-Z][A-Z0-9]{0,9}(?:-[A-Z0-9]{1,5})?$/
const forms = new Set(['10-K', '10-Q', '8-K', '20-F', '40-F', '6-K', '4', 'DEF 14A', 'S-1', '10-K/A', '10-Q/A', '8-K/A'])
const formTitles = { '10-K': 'Annual report', '10-Q': 'Quarterly report', '8-K': 'Current report', '20-F': 'Annual report (foreign issuer)',
  '40-F': 'Annual report (Canadian issuer)', '6-K': 'Report of foreign issuer', '4': 'Statement of changes in beneficial ownership',
  'DEF 14A': 'Proxy statement', 'S-1': 'Registration statement' }
const maxBytes = 8 * 1024 * 1024

export function configureSec({ userAgent = process.env.SEC_USER_AGENT } = {}) {
  // SEC requires an identifying contact. Without operator configuration the provider stays disabled.
  return userAgent && /\S+@\S+|https?:\/\//.test(userAgent) ? createSecProvider({ userAgent }) : undefined
}

export function createSecProvider({ userAgent, fetchImpl = fetch, clock = Date.now, minGapMs = 150 }) {
  const cache = new Map()
  let tickers
  let last = 0
  let chain = Promise.resolve()
  const throttled = task => (chain = chain.then(async () => {
    const wait = last + minGapMs - clock()
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
    last = clock()
    return task()
  }, () => undefined).then(value => value))

  async function getJson(url) {
    const response = await fetchImpl(url, { headers: { 'User-Agent': userAgent, Accept: 'application/json' }, signal: AbortSignal.timeout(8000), redirect: 'error' })
      .catch(() => { throw new ProviderError(503, 'SEC_CONNECTION_ERROR') })
    if (response.status === 429 || response.status === 403) throw new ProviderError(503, 'SEC_RATE_LIMITED')
    if (!response.ok) throw new ProviderError(response.status === 404 ? 404 : 503, response.status === 404 ? 'SEC_NOT_FOUND' : 'SEC_UNAVAILABLE')
    const text = await response.text()
    if (text.length > maxBytes) throw new ProviderError(503, 'SEC_RESPONSE_TOO_LARGE')
    try { return JSON.parse(text) } catch { throw new ProviderError(503, 'SEC_INVALID_JSON') }
  }
  const remember = (key, ttl, loader) => {
    const hit = cache.get(key)
    if (hit && hit.expires > clock()) return hit.value
    const value = loader().catch(error => { cache.delete(key); throw error })
    if (cache.size >= 256) cache.delete(cache.keys().next().value)
    cache.set(key, { value, expires: clock() + ttl })
    return value
  }

  async function cikFor(symbol) {
    tickers ??= remember('tickers', 24 * 3_600_000, () => throttled(() => getJson('https://www.sec.gov/files/company_tickers.json')))
    const map = await tickers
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
      })
    },
  }
}
