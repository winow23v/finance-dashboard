import { ProviderError } from './public-provider.mjs'

// Cboe's own VIX daily history (https://www.cboe.com/tradable_products/vix/vix_historical_data/ links this file;
// cdn.cboe.com answers with a 307 to the same path on cdn-api.cboe.com).
export const CBOE_VIX_URL = 'https://cdn-api.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv'
const HEADER = 'DATE,OPEN,HIGH,LOW,CLOSE'
const MAX_BYTES = 4 * 1024 * 1024

// Off unless the owner sets CBOE_VIX_DAILY=1. The Cboe website terms (cboe.com/terms, updated 2022-11-16) allow one
// copy for personal non-commercial use and otherwise ask for prior written consent to store, transmit or display
// their data (cboe.com/use-of-content), so this stays disabled until that consent or an equivalent decision exists.
// When on, it is memory only: no file, database or backup ever holds the series, and it serves admin requests only.
export function configureCboeVix(env = process.env) {
  return env.CBOE_VIX_DAILY === '1' ? createCboeVix() : undefined
}

const etDay = time => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
  .format(time)

// Latest two confirmed daily closes from the CSV text. Rows must be ascending MM/DD/YYYY dates no later than `today`
// (ET) with a finite close above zero; any other shape is rejected as a whole.
export function parseVixHistory(text, today) {
  if (typeof text !== 'string') throw new ProviderError(502, 'CBOE_VIX_INVALID')
  const lines = text.replace(/^﻿/, '').trim().split(/\r?\n/)
  if (lines[0]?.trim().toUpperCase() !== HEADER || lines.length < 3) throw new ProviderError(502, 'CBOE_VIX_INVALID')
  const rows = []
  for (let index = lines.length - 1; index > 0 && rows.length < 2; index--) {
    const [date, , , , close, extra] = lines[index].split(',')
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date?.trim() ?? '')
    const value = Number(close)
    if (!match || extra !== undefined || close === undefined || close.trim() === '' || !Number.isFinite(value) || value <= 0) {
      throw new ProviderError(502, 'CBOE_VIX_INVALID')
    }
    const day = `${match[3]}-${match[1]}-${match[2]}`
    const parsed = new Date(day + 'T00:00:00Z')
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) throw new ProviderError(502, 'CBOE_VIX_INVALID')
    if (day > today) continue // never show a row dated after the current ET day
    if (rows.length && day >= rows[0].day) throw new ProviderError(502, 'CBOE_VIX_INVALID')
    rows.push({ day, value })
  }
  if (!rows.length) throw new ProviderError(502, 'CBOE_VIX_INVALID')
  const [latest, previous] = rows
  const change = previous ? Math.round((latest.value - previous.value) * 100) / 100 : null
  return {
    value: latest.value, tradingDate: latest.day,
    previousClose: previous?.value ?? null, previousDate: previous?.day ?? null,
    change, changePercent: previous ? Math.round(change / previous.value * 10_000) / 100 : null,
  }
}

export function createCboeVix({ fetchImpl = fetch, clock = Date.now, ttlMs = 30 * 60_000, failureMs = 5 * 60_000, timeoutMs = 8_000 } = {}) {
  let cached = null // { value, expires } or { error, expires }; process memory only
  let pending = null
  async function load() {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetchImpl(CBOE_VIX_URL, { signal: controller.signal, redirect: 'error',
        headers: { accept: 'text/csv' } })
      if (!response.ok) throw new ProviderError(502, 'CBOE_VIX_UNAVAILABLE')
      if (Number(response.headers?.get?.('content-length')) > MAX_BYTES) throw new ProviderError(502, 'CBOE_VIX_INVALID')
      const text = await response.text()
      if (text.length > MAX_BYTES) throw new ProviderError(502, 'CBOE_VIX_INVALID')
      const now = clock()
      return { ...parseVixHistory(text, etDay(now)), close: true, source: 'Cboe', sourceUrl: 'https://www.cboe.com/tradable_products/vix/vix_historical_data/',
        fetchedAt: new Date(now).toISOString(), cacheMinutes: Math.round(ttlMs / 60_000) }
    } catch (error) {
      if (error instanceof ProviderError) throw error
      throw new ProviderError(error?.name === 'AbortError' ? 504 : 502, error?.name === 'AbortError' ? 'CBOE_VIX_TIMEOUT' : 'CBOE_VIX_UNAVAILABLE')
    } finally {
      clearTimeout(timer)
    }
  }
  return async () => {
    if (cached && clock() < cached.expires) {
      if (cached.error) throw Object.assign(new ProviderError(cached.error.statusCode, cached.error.code), { retryAfter: (cached.expires - clock()) / 1000 })
      return cached.value
    }
    // Concurrent requests share one download; a failure is remembered for failureMs (one attempt, no retry loop).
    pending ??= load().then(value => {
      cached = { value, expires: clock() + ttlMs }
      return value
    }, error => {
      cached = { error, expires: clock() + failureMs }
      throw Object.assign(new ProviderError(error.statusCode, error.code), { retryAfter: failureMs / 1000 })
    }).finally(() => { pending = null })
    return pending
  }
}
