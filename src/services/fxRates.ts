import { isNumber, isRecord } from './apiFinanceService'
import { createRequestCache } from './requestCache'
import { guestPreferences } from '../storage/guestStorage'
import { usePublicData } from './usePublicData'


export const pairs = ['USD/KRW', 'EUR/KRW', 'USD/JPY']
export const currencies = ['KRW', 'USD', 'JPY', 'EUR', 'CNY', 'GBP', 'CHF', 'AUD', 'CAD'] as const
export type Currency = typeof currencies[number]
export const maxCurrencies = 5
export const fxKey = 'finance.fx'

export function isCurrency(value: unknown): value is Currency {
  return currencies.some(code => code === value)
}

export function loadPreferences() {
  const stored = guestPreferences.load(fxKey)
  const value = isRecord(stored) ? stored : {}
  const reference = isCurrency(value.reference) ? value.reference : 'KRW'
  const selected = Array.isArray(value.selected)
    ? [...new Set(value.selected.filter(isCurrency))].filter(code => code !== reference).slice(0, maxCurrencies)
    : []
  const defaults: Currency[] = ['USD', 'JPY', 'EUR']
  return { reference, selected: selected.length ? selected : defaults.filter(code => code !== reference), yen100: value.yen100 !== false }
}
export const periods = { '1W': '7일', '1M': '1개월', '3M': '3개월', '1Y': '1년' }
export const detailFormat = new Intl.NumberFormat('ko-KR', { maximumSignificantDigits: 15 })
export const historyPath = (pair: string, period: keyof typeof periods) => {
  const [base, quote] = pair.split('/')
  return '/api/v1/fx/history?' + new URLSearchParams({ base, quote, period })
}

export type Point = { observationDate: string; rate: number }
export type Rate = {
  base: string; quote: string; unit: string; rate: number | null; observationDate: string | null
  collectedAt: string; status: 'unavailable' | 'published_today' | 'previous_publication'; calculated: boolean
}

export function isDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
}
export function isPoint(value: unknown): value is Point {
  return isRecord(value) && isDate(value.observationDate) && isNumber(value.rate) && value.rate > 0
}
export function isRate(value: unknown): value is Rate {
  if (!isRecord(value) || !pairs.includes(`${value.base}/${value.quote}`)
    || value.unit !== `${value.quote} / 1 ${value.base}` || value.kind !== 'reference'
    || typeof value.calculated !== 'boolean' || typeof value.collectedAt !== 'string'
    || !Number.isFinite(Date.parse(value.collectedAt))) return false
  return value.status === 'unavailable' ? value.rate === null && value.observationDate === null
    : (value.status === 'published_today' || value.status === 'previous_publication') && isPoint(value)
}

export const refreshErrors: Readonly<Record<string, string>> = {
  PROVIDER_UNAVAILABLE: '공급자 HTTP 오류',
  PROVIDER_CONNECTION_ERROR: '공급자 연결 실패',
  PROVIDER_TIMEOUT: '응답 시간 초과',
  PROVIDER_RATE_LIMITED: '공급자 요청 제한',
  PROVIDER_BUSY: '공급자 처리 중',
  PROVIDER_INVALID_JSON: 'JSON 형식 오류',
  PROVIDER_BODY_ERROR: '응답 본문 오류',
  PROVIDER_RESPONSE_TOO_LARGE: '응답 크기 한도 초과',
  INVALID_PROVIDER_RESPONSE: '관측값 검증 실패',
}

export function refreshError(code: unknown) {
  if (typeof code !== 'string') return undefined
  return Object.hasOwn(refreshErrors, code) ? refreshErrors[code] : '공급자 갱신 오류'
}

export function parseLatest(data: unknown) {
  if (!isRecord(data) || !Array.isArray(data.rates) || !data.rates.every(isRate)
    || new Set(data.rates.map(rate => `${rate.base}/${rate.quote}`)).size !== pairs.length
    || data.rates.length !== pairs.length) throw new Error('Invalid reference rates')
  const reference = data.reference
  const error = refreshError(data.refreshError)
  if (reference === undefined) return { rates: data.rates, refreshError: error }
  if (!isRecord(reference) || reference.kind !== 'reference' || !isDate(reference.observationDate)
    || typeof reference.collectedAt !== 'string' || !Number.isFinite(Date.parse(reference.collectedAt))
    || (reference.status !== 'published_today' && reference.status !== 'previous_publication') || !isRecord(reference.rates)) {
    throw new Error('Invalid ECB reference table')
  }
  const table: Partial<Record<Currency, Partial<Record<Currency, number | null>>>> = {}
  for (const base of currencies) {
    const row = reference.rates[base]
    if (!isRecord(row)) throw new Error('Invalid ECB currency')
    const values: Partial<Record<Currency, number | null>> = {}
    for (const quote of currencies) {
      if (quote === base) continue
      const rate = row[quote]
      if (rate !== null && (!isNumber(rate) || rate <= 0)) throw new Error('Invalid ECB cross rate')
      values[quote] = rate
    }
    table[base] = values
  }
  return { rates: data.rates, refreshError: error, reference: {
    observationDate: reference.observationDate, collectedAt: reference.collectedAt, status: reference.status, table,
  } }
}
export function parseHistory(data: unknown) {
  if (!isRecord(data) || !Array.isArray(data.points) || !data.points.every(isPoint)) throw new Error('Invalid rate history')
  const source = isRecord(data.source) && typeof data.source.agency === 'string' && typeof data.source.name === 'string'
    ? data.source.name + ' · ' + data.source.agency : undefined
  return {
    points: data.points,
    refreshError: refreshError(data.refreshError),
    calculated: data.kind === 'reference' && typeof data.calculated === 'boolean' ? data.calculated : undefined,
    base: typeof data.base === 'string' ? data.base : undefined,
    quote: typeof data.quote === 'string' ? data.quote : undefined,
    period: typeof data.period === 'string' ? data.period : undefined,
    source,
  }
}

export const latestCache = createRequestCache<ReturnType<typeof parseLatest>>(3, 15 * 60_000)
export const historyCache = createRequestCache<ReturnType<typeof parseHistory>>(25, 15 * 60_000)

export function latestRate(latest: ReturnType<typeof parseLatest> | null | undefined, base: Currency, quote: Currency) {
  if (latest?.reference) return {
    ...latest.reference, rate: latest.reference.table[base]?.[quote] ?? null, calculated: base !== 'EUR',
  }
  const legacy = latest?.rates.find(row => row.base === base && row.quote === quote)
  if (legacy) return legacy
  const inverse = latest?.rates.find(row => row.base === quote && row.quote === base)
  if (inverse?.rate != null) return { ...inverse, rate: 1 / inverse.rate, calculated: true }
  const inKrw = latest?.rates.find(row => row.base === 'USD' && row.quote === 'KRW')
  const inYen = latest?.rates.find(row => row.base === 'USD' && row.quote === 'JPY')
  if (base === 'JPY' && quote === 'KRW' && inKrw?.rate != null && inYen?.rate != null && inKrw.observationDate === inYen.observationDate) {
    return { ...inKrw, rate: inKrw.rate / inYen.rate, calculated: true }
  }
}

export function basisLabel(code: string, multiplier: number) {
  return code === 'JPY' ? `${multiplier}엔당` : `${multiplier} ${code}당`
}

/** Shared ECB/Frankfurter reference rates: one cached request for the ticker, overview and FX dashboard. */
export function useFxLatest(revision: number, enabled = true) {
  return usePublicData(enabled ? '/api/v1/fx/latest' : undefined, revision, parseLatest, undefined, true, latestCache)
}
