import { readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { krxCollectionEndpoints } from './krx-provider.mjs'
import { isDay, ProviderError, healthMetadata } from './public-provider.mjs'

const providers = ['krx', 'fx', 'ecos', 'dart', 'yfinance', 'kr-intraday']
const incidentStatuses = new Set(['Degraded', 'Stale', 'Unavailable', 'Rate Limited'])
const usIndices = new Set(['^GSPC', '^IXIC', '^DJI'])
const usStockLimit = 64
const idle = 'Not Yet Collected'
const awaiting = 'Pending Publication'
const restored = 'Restored'
const savedStatuses = new Set([...incidentStatuses, 'Healthy', awaiting, restored])
const symbolPattern = /^(?:\^[A-Z]{3,5}|[A-Z][A-Z0-9]{0,9}(?:-[A-Z0-9]{1,5})?)$/
const codePattern = /^(?:PROVIDER_|KRX_|FX_|ECOS_|DART_|US_)[A-Z0-9_]{1,48}$/
const safeCode = value => typeof value === 'string' && codePattern.test(value) ? value : null
const limited = code => code === 'DART_PROVIDER_LIMITED' || code?.endsWith('RATE_LIMITED')
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null

function resultStatus(data, error, configured, refreshFailed = false) {
  if (!configured || error?.endsWith('CONFIGURATION_MISSING') || data?.reason === 'provider-not-configured') return 'Not Configured'
  if (limited(error) || limited(safeCode(data?.filingsError)) || limited(safeCode(data?.financialsError)) || data?.reason === 'rate-limited'
    || data?.indicators?.some(item => limited(safeCode(item.code)))) return 'Rate Limited'
  if (error || refreshFailed || data?.reason === 'provider-error') {
    return data?.tradingDate || data?.reference?.observationDate || data?.collectedAt ? 'Stale' : 'Unavailable'
  }
  if (data?.filingsError || data?.financialsError || data?.indicators?.some(item => item.status === 'unavailable' && safeCode(item.code))) return 'Degraded'
  // A scheduled collection window or closed market can legitimately have no fresh observation.
  if (data?.status === 'stale') return 'Stale'
  if (data?.status === 'unavailable') return ['collecting', 'not-published', 'weekend', 'before-collection'].includes(data.reason)
    ? idle : 'Unavailable'
  if (data?.usingPreviousClose && !['weekend', 'before-collection', 'not-published'].includes(data.reason)) return 'Stale'
  return 'Healthy'
}

// Rows survive a restart so a deploy does not look like missing data. A restored success is shown as a
// previous record, never as Healthy; restored failures stay failures until a new observation.
function restoreRows(file, rows, incidents, fromDisk, now) {
  let saved
  try { saved = JSON.parse(readFileSync(file, 'utf8')) } catch { return }
  for (const entry of Array.isArray(saved?.providers) ? saved.providers : []) {
    const row = rows.get(entry?.provider)
    if (!row || row.status === 'Not Configured' || !savedStatuses.has(entry.status)) continue
    rows.set(entry.provider, { ...row,
      status: incidentStatuses.has(entry.status) ? entry.status : restored,
      attemptedAt: timestamp(entry.attemptedAt), succeededAt: timestamp(entry.succeededAt),
      observationDate: isDay(entry.observationDate) ? entry.observationDate : null,
      errorCode: safeCode(entry.errorCode),
      consecutiveFailures: Number.isSafeInteger(entry.consecutiveFailures) && entry.consecutiveFailures > 0 ? entry.consecutiveFailures : 0 })
    fromDisk.add(entry.provider)
    if (incidentStatuses.has(entry.status)) incidents.set(entry.provider, { start: now, notified: entry.incidentNotified === true })
  }
}

export function createProviderHealth({ configured = {}, clock = Date.now, alertDelayMs = 120_000, stateFile } = {}) {
  const rows = new Map(providers.map(provider => [provider, {
    provider, status: configured[provider] === false ? 'Not Configured' : idle,
    attemptedAt: null, succeededAt: null, observationDate: null, responseMs: null, httpStatus: null,
    errorCode: null, usedCache: null, retries: 0, consecutiveFailures: 0,
  }]))
  const incidents = new Map()
  const fromDisk = new Set()
  if (stateFile) restoreRows(stateFile, rows, incidents, fromDisk, clock())
  let writing = Promise.resolve()
  function persist() {
    if (!stateFile) return
    const body = JSON.stringify({ providers: [...rows.values()].map(row => ({ ...row, incidentNotified: incidents.get(row.provider)?.notified === true })) })
    // Status is diagnostic only: a failed write must not affect any data request.
    writing = writing.then(async () => {
      await writeFile(stateFile + '.tmp', body, { mode: 0o600 })
      await rename(stateFile + '.tmp', stateFile)
    }).catch(() => {})
  }
  const events = []
  const krxEndpoints = new Map()
  const krxNameMapping = new Map()
  const usIndexObservations = new Map()
  const usStockObservations = new Map()
  const severity = [idle, 'Healthy', awaiting, 'Not Configured', 'Degraded', 'Stale', 'Unavailable', 'Rate Limited']

  function record(provider, status, fields, countFailure = true) {
    const previous = rows.get(provider)
    if (!previous) return
    // "Nothing new yet" is not an observation: it must not erase a record restored from before the restart.
    if (status === idle && fromDisk.has(provider)) return
    fromDisk.delete(provider)
    const now = clock()
    const at = new Date(now).toISOString()
    const failed = incidentStatuses.has(status)
    const incident = incidents.get(provider)
    if (failed) {
      if (!incident && countFailure) incidents.set(provider, { start: now, notified: false })
      else if (incident && countFailure && !incident.notified && now - incident.start >= alertDelayMs) {
        incident.notified = true
        events.push({ provider, at, kind: 'incident', status })
      }
    } else if (status !== idle && status !== awaiting) {
      if (incident?.notified && status === 'Healthy') events.push({ provider, at, kind: 'recovery', status })
      incidents.delete(provider)
    }
    if (events.length > 20) events.shift()
    rows.set(provider, { ...previous, ...fields, status, attemptedAt: fields.attemptedAt ?? at,
      succeededAt: [previous.succeededAt, fields.succeededAt].filter(Boolean).sort().at(-1) ?? null,
      observationDate: fields.observationDate ?? previous.observationDate,
      consecutiveFailures: failed ? previous.consecutiveFailures + Number(countFailure) : status === idle || status === awaiting ? previous.consecutiveFailures : 0 })
    persist()
  }

  function recordResult(provider, data, error, responseMs, scope) {
    if (provider === 'dart' && error instanceof ProviderError && error.statusCode === 404 && error.code === 'COMPANY_NOT_FOUND') return
    if (provider === 'yfinance' && data?.reason === 'unsupported') return
    const metadata = data?.[healthMetadata] ?? error?.[healthMetadata]
    const detail = data?.reference ?? data
    const errorCode = safeCode(data?.refreshError) ?? (error instanceof ProviderError ? safeCode(error.code) : null)
    const status = error && !errorCode ? 'Unavailable' : resultStatus(data, errorCode, configured[provider] !== false, Boolean(data?.refreshError))
    const published = provider === 'ecos' ? (data?.indicators ?? []).filter(item => item.status === 'published') : []
    const newest = values => values.filter(Boolean).sort().at(-1)
    const date = detail?.observationDate ?? data?.tradingDate ?? data?.quote?.tradingDate ?? data?.latestDate
      ?? newest(published.map(item => isDay(item.observationDate) ? item.observationDate : null))
      ?? (provider === 'dart' && newest((data?.filings ?? []).map(item => isDay(item.filedAt) ? item.filedAt : null)))
    const succeededAt = timestamp(detail?.collectedAt) ?? newest(published.map(item => timestamp(item.collectedAt)))
      ?? (provider === 'dart' && status === 'Healthy' && metadata?.attempted !== false ? new Date(clock()).toISOString() : null)
    const fields = {
      attemptedAt: timestamp(metadata?.attemptedAt), succeededAt, observationDate: isDay(date) ? date : null,
      responseMs, httpStatus: error ? error.statusCode ?? 500 : 200,
      errorCode: errorCode ?? safeCode(data?.filingsError) ?? safeCode(data?.financialsError)
        ?? (provider === 'ecos' ? (data?.indicators ?? []).map(item => safeCode(item.code)).find(Boolean) : null),
      usedCache: metadata?.usedCache ?? (data?.usingPreviousClose === true || Boolean(data?.refreshError)
        || data?.status === 'stale' || (provider === 'yfinance' && Boolean(data?.collectedAt)) ? true : null),
      retries: metadata?.retries ?? 0,
    }
    if (provider !== 'yfinance') {
      record(provider, status, fields, metadata?.attempted !== false)
      return
    }
    const observations = usIndices.has(scope) ? usIndexObservations : usStockObservations
    const key = typeof scope === 'string' && (usIndices.has(scope) || /^[A-Z][A-Z0-9]{0,9}(?:-[A-Z0-9]{1,5})?$/.test(scope))
      ? scope : 'other'
    const before = observations.get(key)
    if (status === idle && before) return
    if (observations === usStockObservations && !before && observations.size >= usStockLimit) {
      const replaceable = [...observations].find(([, observation]) => !incidentStatuses.has(observation.status))
      // Healthy reads cannot displace the only evidence of an active incident.
      if (!replaceable && !incidentStatuses.has(status)) return
      observations.delete(replaceable?.[0] ?? observations.keys().next().value)
    }
    observations.delete(key)
    observations.set(key, { status, fields })
    const all = [...usIndexObservations.values(), ...usStockObservations.values()]
    const worst = all.reduce((a, b) => severity.indexOf(a.status) > severity.indexOf(b.status) ? a : b)
    // The status is the worst one, but one lagging stock must not date the whole provider: the card's
    // date comes from the indices (their worst one), and lagging symbols are listed separately.
    const indices = [...usIndexObservations.values()]
    const dated = indices.length ? indices.reduce((a, b) => severity.indexOf(a.status) > severity.indexOf(b.status) ? a
      : severity.indexOf(a.status) < severity.indexOf(b.status) ? b
        : (b.fields.observationDate ?? '') > (a.fields.observationDate ?? '') ? b : a) : worst
    record(provider, worst.status, { ...worst.fields, succeededAt: fields.succeededAt,
      observationDate: dated.fields.observationDate },
      incidentStatuses.has(status) && ((!fields.attemptedAt && !fields.observationDate)
        || before?.status !== status || before?.fields.observationDate !== fields.observationDate
        || before?.fields.attemptedAt !== fields.attemptedAt))
  }

  return {
    async observe(provider, load, scope) {
      const start = performance.now()
      try {
        const result = await load()
        recordResult(provider, result, null, Math.round(performance.now() - start), scope)
        return result
      } catch (error) {
        recordResult(provider, null, error, Math.round(performance.now() - start), scope)
        throw error
      }
    },
    krx(entry) {
      // Name mapping (KRX listing catalogue -> trade rows) is separate from DART's corp_code mapping and from endpoint collection.
      // It proves only that a cached catalogue was matched. It is NOT a collection result, so the provider status is left untouched.
      if (entry.event === 'krx-name-mapping' && (entry.market === 'KOSPI' || entry.market === 'KOSDAQ')) {
        const total = Number.isInteger(entry.total) ? entry.total : null, mapped = Number.isInteger(entry.mapped) ? entry.mapped : null
        krxNameMapping.set(entry.market, { tradingDate: isDay(entry.tradingDate) ? entry.tradingDate : null, total, mapped,
          at: new Date(clock()).toISOString() })
        return
      }
      if (entry.event !== 'krx-collection' || !krxCollectionEndpoints.includes(entry.endpoint)) return
      const code = safeCode(entry.code)
      const previous = krxEndpoints.get(entry.endpoint)
      const missing = entry.result === 'empty' || entry.result === 'fallback'
      const status = entry.result === 'error'
        ? resultStatus({ tradingDate: entry.latestDate }, code ?? 'KRX_UNAVAILABLE', true)
        : missing && !entry.pendingPublication ? entry.latestDate ? 'Stale' : 'Unavailable'
          : missing ? previous?.status ?? awaiting : 'Healthy'
      krxEndpoints.set(entry.endpoint, { status, entry, code: code ?? (missing && entry.pendingPublication ? previous?.code : null) })
      const worst = [...krxEndpoints.values()].reduce((a, b) =>
        severity.indexOf(a.status) > severity.indexOf(b.status) ? a : b)
      const latest = worst.entry
      record('krx', worst.status, {
        attemptedAt: timestamp(entry.at), succeededAt: timestamp(entry.collectedAt), errorCode: worst.code,
        observationDate: isDay(latest.latestDate) ? latest.latestDate : null, usedCache: latest.result !== 'available' && isDay(latest.latestDate),
        responseMs: Number.isFinite(latest.elapsedMs) ? latest.elapsedMs : null,
        httpStatus: Number.isInteger(latest.httpStatus) ? latest.httpStatus : null,
        retries: Number.isInteger(latest.retries) ? latest.retries : 0,
      }, incidentStatuses.has(status) && !(missing && entry.pendingPublication))
    },
    flush: () => writing,
    snapshot() {
      const lagging = [...usIndexObservations, ...usStockObservations]
        .filter(([symbol, observation]) => incidentStatuses.has(observation.status) && symbolPattern.test(symbol))
        .map(([symbol, observation]) => ({ symbol, observationDate: observation.fields.observationDate }))
      // A failed endpoint must not read as "nothing collected": say how many are fine and which are not.
      const failedEndpoints = [...krxEndpoints].filter(([, value]) => incidentStatuses.has(value.status))
        .map(([endpoint, value]) => ({ endpoint, code: value.code ?? null }))
      const krxDetail = { ...(krxNameMapping.size && { nameMapping: Object.fromEntries(krxNameMapping) }),
        ...(failedEndpoints.length && { endpoints: { ok: [...krxEndpoints.values()].filter(value => value.status === 'Healthy').length, total: krxCollectionEndpoints.length, failed: failedEndpoints } }) }
      return { providers: [...rows.values()].map(row => row.provider === 'krx' ? { ...row, ...krxDetail }
        : row.provider === 'yfinance' && lagging.length ? { ...row, laggingSymbols: lagging } : row), alerts: { mode: 'test', events: [...events] } }
    },
  }
}
