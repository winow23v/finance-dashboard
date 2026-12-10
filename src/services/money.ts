import { financialNumber } from './financialNumbers'

/** "12,345원" / "$1,234.56", with an explicit sign when asked. */
export function formatMoney(value: number, currency: 'KRW' | 'USD', signed = false) {
  const sign = signed && value > 0 ? '+' : value < 0 ? '−' : ''
  const amount = Math.abs(value)
  return currency === 'KRW' ? sign + Math.round(amount).toLocaleString('ko-KR') + '원' : sign + '$' + financialNumber(amount, 2)
}
