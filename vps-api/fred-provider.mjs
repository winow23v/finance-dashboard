import { performance } from 'node:perf_hooks'

const board = 'Board of Governors of the Federal Reserve System (US)'
const bls = 'U.S. Bureau of Labor Statistics'
const series = [
  { id: 'DFEDTARU', name: '미국 기준금리 목표 상단', agency: board, frequency: 'D', staleDays: 3 },
  { id: 'DGS10', name: '미국 10년물 국채금리', agency: board, frequency: 'D', staleDays: 7 },
  { id: 'CPIAUCSL', name: '미국 소비자물가지수 (계절조정)', agency: bls, frequency: 'M', staleDays: 62 },
  { id: 'UNRATE', name: '미국 실업률 (계절조정)', agency: bls, frequency: 'M', staleDays: 62 },
  { id: 'DGS2', name: '미국 2년물 국채금리', agency: board, frequency: 'D', staleDays: 7 },
  { id: 'FEDFUNDS', name: '미국 연방기금금리', agency: board, frequency: 'M', staleDays: 62 },
  // Daily close of the CBOE VIX, used only by the US market overview (the yfinance collector has no ^VIX).
  { id: 'VIXCLS', name: 'CBOE 변동성지수 (VIX) 종가', agency: 'Chicago Board Options Exchange', frequency: 'D', staleDays: 7, units: 'Index', unit: 'index' },
]

export const fredSeriesIds = series.map(({ id }) => id)
// The 경제지표 screen's default set; VIXCLS is requested separately by the US overview.
export const economySeriesIds = fredSeriesIds.filter(id => id !== 'VIXCLS')

const dayMs = 86_400_000
const maxBytes = 64 * 1024

export class FredError extends Error {
  constructor(statusCode, code = statusCode === 503 ? 'FRED_UNAVAILABLE' : 'FRED_UPSTREAM_ERROR') {
    super(statusCode === 503 ? 'FRED temporarily unavailable' : 'Invalid or failed FRED response')
    this.statusCode = statusCode
    this.code = code
  }
}

function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value + 'T')
}

async function readFredResponse(response) {
  if (response.ok) return readJson(response)
  if (response.status === 400) {
    const body = await readJson(response).catch(() => null)
    if (typeof body?.error_message === 'string' && /\bapi_key\b/i.test(body.error_message)) {
      throw new FredError(502, 'FRED_AUTH_REJECTED')
    }
    throw new FredError(502)
  }
  if (response.body) void response.body.cancel().catch(() => {})
  if ([401, 403, 423].includes(response.status)) throw new FredError(502, 'FRED_ACCESS_DENIED')
  if (response.status === 429) throw new FredError(503, 'FRED_RATE_LIMITED')
  throw new FredError(response.status === 503 ? 503 : 502)
}

async function readJson(response) {
  if (!response.body || Number(response.headers.get('content-length')) > maxBytes) {
    if (response.body) void response.body.cancel().catch(() => {})
    throw new FredError(502)
  }
  const reader = response.body.getReader()
  const chunks = []
  let bytes = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => {})
        throw new FredError(502)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'))
}

function normalize(definition, metadata, observations, collectedAt) {
  const { id, name, agency, frequency, staleDays, units = 'Percent', unit = '%' } = definition
  const cpi = id === 'CPIAUCSL'
  const info = metadata?.seriess?.[0]
  const rows = observations?.observations
  const expectedFrequency = info?.frequency_short === frequency ||
    (id === 'DFEDTARU' && info?.frequency === 'Daily, 7-Day')
  if (!Array.isArray(metadata?.seriess) || metadata.seriess.length !== 1 ||
    info?.id !== id || !expectedFrequency ||
    (cpi ? info.units !== 'Index 1982-1984=100' : info.units !== units) ||
    !Array.isArray(rows) || rows.length > (cpi ? 24 : 14)) throw new FredError(502)

  const values = new Map()
  for (const row of rows) {
    const { date, value } = row ?? {}
    if (!isDate(date) || (frequency === 'M' && !date.endsWith('-01')) || values.has(date) ||
      typeof value !== 'string' || (value !== '.' && !/^[+-]?\d+(?:\.\d+)?$/.test(value))) {
      throw new FredError(502)
    }
    const numeric = value === '.' ? null : Number(value)
    if (numeric !== null && (!Number.isFinite(numeric) || (cpi && numeric <= 0))) throw new FredError(502)
    values.set(date, numeric)
  }

  const dates = [...values.keys()].sort().reverse()
  const validDates = dates.filter(date => values.get(date) !== null)
  // Preserve the latest reported period for unemployment, including an explicit missing value.
  const observationDate = (id === 'UNRATE' ? dates[0] : validDates[0]) ?? null
  const value = values.get(observationDate) ?? null
  const previousDate = value === null ? null : frequency === 'D' ? validDates[1] ?? null :
    new Date(Date.parse(observationDate) - dayMs).toISOString().slice(0, 7) + '-01'
  const previousValue = values.get(previousDate)
  const source = { name: 'FRED', agency, url: `https://fred.stlouisfed.org/series/${id}` }
  const common = {
    seriesId: id, releaseDate: null, collectedAt, source,
    frequency: id === 'DFEDTARU' ? 'daily-7-day' : frequency === 'D' ? 'daily' : 'monthly',
  }
  function indicator(id, name, unit, value, date = observationDate) {
    return {
      ...common, id, name, unit, value, observationDate: date,
      stale: value === null ? null : Date.parse(collectedAt) - Date.parse(date) >= staleDays * dayMs,
    }
  }
  const result = [{
    ...indicator(id, name, cpi ? 'index' : unit, value),
    previousObservationDate: previousValue == null ? null : previousDate,
    change: value === null || previousValue == null ? null : value - previousValue,
  }]
  if (cpi) {
    const currentDate = dates[0] ?? null
    const currentValue = values.get(currentDate) ?? null
    const comparisonPeriod = currentDate === null ? null :
      `${String(Number(currentDate.slice(0, 4)) - 1).padStart(4, '0')}${currentDate.slice(4)}`
    const previous = values.get(comparisonPeriod)
    const change = currentValue !== null && previous != null ? ((currentValue - previous) / previous) * 100 : null
    result.push({
      ...indicator('CPIAUCSL_YOY', '미국 소비자물가 상승률 (전년 동월 대비, 계절조정)', '%',
        Number.isFinite(change) ? change : null, currentDate),
      comparisonPeriod,
      missingReason: currentValue === null ? 'CURRENT_MISSING' : previous == null ? 'COMPARISON_MISSING' : null,
    })
  }
  return result
}

export function createFredProvider({
  fetchImpl = fetch,
  now = () => new Date(),
  timeoutMs = 9000,
  retryDelayMs = 300,
  clock = () => performance.now(),
  maxBatchesPerMinute = 8,
  enabledSeries = economySeriesIds,
  cacheMs = 0,
} = {}) {
  const selectedSeries = series.filter(({ id }) => enabledSeries.includes(id))
  if (!selectedSeries.length) throw new Error('No FRED series configured')
  let cached
  let pending
  let draining = false
  const started = []

  async function load(apiKey) {
    const controller = new AbortController()
    const { signal } = controller
    let timer
    // Settles at the deadline even if a fetch implementation ignores the abort signal.
    const aborted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(new FredError(503, 'FRED_TIMEOUT')), { once: true }))
    aborted.catch(() => {})
    async function request(path, id, params) {
      const url = new URL(path, 'https://api.stlouisfed.org')
      url.search = new URLSearchParams({ series_id: id, api_key: apiKey, file_type: 'json', ...params })
      const once = () => Promise.race([aborted, Promise.resolve(fetchImpl(url, { signal, redirect: 'error', cache: 'no-store' })).then(readFredResponse)])
      try {
        return await once()
      } catch (error) {
        // One retry for a transient upstream failure (network error, 5xx) while the deadline allows. Auth,
        // rate-limit and timeout outcomes are final.
        const transient = !(error instanceof FredError) || ['FRED_UNAVAILABLE', 'FRED_UPSTREAM_ERROR'].includes(error.code)
        if (!transient || signal.aborted) throw error
        await Promise.race([aborted, new Promise(resolve => setTimeout(resolve, retryDelayMs))])
        return once()
      }
    }

    try {
      let timedOut = false
      timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
      const requests = selectedSeries.map(({ id }) => Promise.all([
        request('/fred/series', id),
        request('/fred/series/observations', id, { sort_order: 'desc', limit: id === 'CPIAUCSL' ? '24' : '14' }),
      ]))
      draining = true
      // One slow or invalid series no longer blanks the others: each series is normalized on its own.
      const settled = await Promise.allSettled(requests).finally(() => { draining = false })
      const collectedAt = now().toISOString()
      const failures = []
      const indicators = selectedSeries.flatMap((definition, index) => {
        const result = settled[index]
        if (result.status === 'rejected') { failures.push(result.reason); return [] }
        try { return normalize(definition, ...result.value, collectedAt) } catch (error) { failures.push(error); return [] }
      })
      if (!indicators.length) throw failures.find(error => error instanceof FredError && error.code !== 'FRED_UPSTREAM_ERROR')
        ?? (timedOut ? new FredError(503, 'FRED_TIMEOUT') : failures[0])
      return { source: { label: 'FRED', simulated: false }, indicators }
    } catch (error) {
      if (error instanceof FredError) throw error
      throw new FredError(502)
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }

  return function getIndicators() {
    const apiKey = process.env.FRED_API_KEY?.trim()
    if (!apiKey) throw new FredError(503, 'FRED_CONFIGURATION_MISSING')
    if (pending) return pending
    const time = clock()
    if (cached && cached.expires > time) return cached.data
    // No stale fallback: the FRED API terms forbid storing/caching FRED content beyond the existing short cache
    // (ops/PROVIDER-REVIEW-20261210.txt), so a failed refresh stays an error.
    while (started.length && time - started[0] >= 60_000) started.shift()
    if (draining || started.length >= maxBatchesPerMinute) throw new FredError(503)
    started.push(time)
    pending = load(apiKey).then(data => {
      if (cacheMs > 0) cached = { data, expires: clock() + cacheMs }
      return data
    }).finally(() => { pending = undefined })
    return pending
  }
}


export function configureMemberFred({ configuredSeries = process.env.FRED_MEMBER_SERIES, ...options } = {}) {
  // An explicitly empty value disables member FRED. Unset uses the supported series.
  const enabledSeries = configuredSeries === undefined ? economySeriesIds
    : configuredSeries.split(',').map(id => id.trim()).filter(Boolean)
  if (new Set(enabledSeries).size !== enabledSeries.length || enabledSeries.some(id => !fredSeriesIds.includes(id))) {
    throw new Error('Invalid FRED member series configuration')
  }
  return enabledSeries.length ? createFredProvider({ cacheMs: 5 * 60_000, ...options, enabledSeries }) : undefined
}

// Latest VIX daily close for the US overview: { value, change, changePercent, observedAt } or null. Needs FRED_API_KEY.
// Opt-in (FRED_VIX_FALLBACK=1, see server.mjs): VIXCLS is CBOE data redistributed by FRED and the FRED terms
// limit caching, so it stays off until the owner decides. Same 5 minute cache as the economy series.
export function configureMemberFredVix(options = {}) {
  const load = createFredProvider({ cacheMs: 5 * 60_000, maxBatchesPerMinute: 2, ...options, enabledSeries: ['VIXCLS'] })
  return async () => {
    const row = (await load()).indicators[0]
    if (!row || row.value === null) return null
    const previous = row.change === null ? null : row.value - row.change
    return { value: row.value, change: row.change, changePercent: previous ? row.change / previous * 100 : null,
      observedAt: row.observationDate, source: 'FRED VIXCLS (CBOE 일 종가)' }
  }
}
