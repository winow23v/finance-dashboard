import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { canConvertPrice, formatDisplayPrice, pricePair, type DisplayCurrency, type DisplayFxBasis } from '../services/displayCurrency'

const storageKey = 'finance.displayCurrency'
type CurrencyState = {
  basis?: DisplayFxBasis | null
  primary: DisplayCurrency
  setPrimary: (currency: DisplayCurrency) => void
}
const CurrencyContext = createContext<CurrencyState>({ primary: 'KRW', setPrimary: () => {} })

export function DisplayCurrencyProvider({ basis, children }: { basis?: DisplayFxBasis | null; children: ReactNode }) {
  const [primary, set] = useState<DisplayCurrency>(() => {
    try { return localStorage.getItem(storageKey) === 'USD' ? 'USD' : 'KRW' } catch { return 'KRW' }
  })
  // The app re-renders on every poll; prices re-render only when the rate or the choice changes.
  const { rate, observationDate, delayed } = basis ?? {}
  const value = useMemo(() => ({ basis: { rate, observationDate, delayed }, primary, setPrimary: (currency: DisplayCurrency) => {
    set(currency)
    try { localStorage.setItem(storageKey, currency) } catch { /* preference is optional */ }
  } }), [rate, observationDate, delayed, primary])
  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>
}

export const useDisplayCurrency = () => useContext(CurrencyContext)

export function DisplayCurrencyToggle() {
  const { basis, primary, setPrimary } = useContext(CurrencyContext)
  const enabled = canConvertPrice(basis)
  const title = enabled ? 'ECB 환율 기준일 ' + basis.observationDate + (basis.delayed ? ' · 갱신 지연(이전 정상값)' : '') : '확인된 USD/KRW 환율이 없어 원래 통화로 표시합니다.'
  return <div className="segmented segmented-sm display-currency-toggle" role="group" aria-label="기준 통화 전환" title={title}>
    <button type="button" disabled={!enabled} aria-label="원화 기준" aria-pressed={enabled && primary === 'KRW'} onClick={() => setPrimary('KRW')}>원화</button>
    <button type="button" disabled={!enabled} aria-label="달러 기준" aria-pressed={enabled && primary === 'USD'} onClick={() => setPrimary('USD')}>달러</button>
  </div>
}

/** Use on stock-price surfaces only; do not use for change amounts, holdings, settlement, indices or yields. */
export function DisplayPrice({ value, currency, fallback, as: Tag = 'span' }: {
  value: number | null | undefined; currency: unknown; fallback?: ReactNode; as?: 'span' | 'strong' | 'b'
}) {
  const { basis, primary } = useContext(CurrencyContext)
  const pair = pricePair(value, currency, primary, basis)
  if (!pair) return fallback ?? '—'
  const main = formatDisplayPrice(pair.main)
  const secondary = pair.secondary && formatDisplayPrice(pair.secondary)
  const basisText = canConvertPrice(basis) ? 'ECB ' + basis.observationDate + (basis.delayed ? ' · 갱신 지연' : '') : undefined
  return <span className="display-price">
    <Tag className="display-price-main" aria-label={pair.main.converted ? main + ' 환산가 · ' + basisText : undefined}>{main}</Tag>
    {secondary && pair.secondary && <small className="display-price-other" aria-label={secondary + (pair.secondary.converted ? ' 환산가 · ' + basisText : ' 원래 통화')}>
      {secondary}
    </small>}
  </span>
}
