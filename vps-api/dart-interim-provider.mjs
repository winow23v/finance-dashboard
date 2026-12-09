import { interimCodes } from './dart-filing-watch-provider.mjs'

// Latest interim report vs the preceding annual report. Income statement only: the OPEN DART guide does not document
// how quarterly cash-flow amounts accumulate, so no TTM cash flow and no derived fourth quarter are produced.
const metrics = ['revenue', 'operatingIncome', 'netIncome', 'parentNetIncome']
const months = { q1: 3, half: 6, q3: 9 }
const integer = value => typeof value?.value === 'string' && /^-?\d+$/.test(value.value) ? BigInt(value.value) : null
const monthIndex = day => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7))
const percent = (current, base) => base !== null && base > 0n && current !== null ? Number((current - base) * 10_000n / base) / 100 : null

export function buildInterim(interim, annualReports) {
  if (!interim || interim.status !== 'available') return null
  const period = interimCodes[interim.reportCode]
  if (!period) return null
  // The annual report must end exactly one interim length before this report, on the same consolidation scope.
  const annual = interim.fiscalEnd ? annualReports.find(report => report.status === 'available' && report.fiscalEnd &&
    monthIndex(interim.fiscalEnd) - monthIndex(report.fiscalEnd) === months[period]) : null
  const reason = !interim.fiscalEnd ? 'interim-period-unverified' : !annual ? 'preceding-annual-report-unavailable'
    : annual.scope !== interim.scope ? 'consolidation-scope-differs' : null
  const rows = metrics.flatMap(id => {
    const account = interim.accounts.find(item => item.id === id)
    if (!account || account.basis !== 'year-to-date' || account.quality !== 'reported') return []
    const ytd = integer(account.current), prior = integer(account.previous)
    const base = reason ? null : annual.accounts.find(item => item.id === id && item.quality === 'reported' && item.currency === account.currency)
    const full = integer(base?.current)
    return [{ id, currency: account.currency, yearToDate: ytd === null ? null : String(ytd), priorYearToDate: prior === null ? null : String(prior),
      quarter: period === 'q1' ? account.current.value : account.reportedQuarter?.current?.value ?? null,
      yearOverYearPercent: percent(ytd, prior),
      trailingTwelveMonths: full === null || ytd === null || prior === null ? null : String(full + ytd - prior) }]
  })
  return { year: interim.year, period, fiscalEnd: interim.fiscalEnd, scope: interim.scope, receipt: interim.receipt,
    collectedAt: interim.collectedAt, trailingReason: reason, metrics: rows }
}
