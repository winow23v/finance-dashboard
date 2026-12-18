export type DisplayCurrency = 'KRW' | 'USD'
export type DisplayFxBasis = {
  rate?: number | null
  observationDate?: string | null
  delayed?: boolean
}

type Price = { value: number; currency: DisplayCurrency; converted: boolean }
const krw = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 })
const usd = new Intl.NumberFormat('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const nativeUsd = new Intl.NumberFormat('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

export function canConvertPrice(basis?: DisplayFxBasis | null): basis is DisplayFxBasis & { rate: number; observationDate: string } {
  return positive(basis?.rate) && typeof basis?.observationDate === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(basis.observationDate) && Number.isFinite(Date.parse(basis.observationDate))
}

export function pricePair(value: number | null | undefined, currency: unknown, primary: DisplayCurrency, basis?: DisplayFxBasis | null) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (currency !== 'USD' && currency !== 'KRW')) return null
  const original: Price = { value, currency, converted: false }
  const convertedValue = canConvertPrice(basis) ? (currency === 'USD' ? value * basis.rate : value / basis.rate) : null
  if (convertedValue === null || !Number.isFinite(convertedValue)) return { main: original, secondary: null }
  const converted: Price = { value: convertedValue, currency: currency === 'USD' ? 'KRW' : 'USD', converted: true }
  return primary === currency ? { main: original, secondary: converted } : { main: converted, secondary: original }
}

export function formatDisplayPrice({ value, currency, converted }: Price) {
  if (currency === 'KRW') return krw.format(value) + '원'
  // Avoid turning a real native sub-dollar quote into $0.00. Converted prices remain two decimals.
  return '$' + (!converted && value > 0 && value < 1 ? nativeUsd : usd).format(value)
}
