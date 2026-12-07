import { hasAnnualPeriod } from './fundamental-ratios-provider.mjs'

// Figures shown only in the company analysis (not part of the stored 8-metric fundamentals contract). Annual and
// trailing-twelve-month values are kept apart; a missing or unverified operand yields null with a reason.
const reported = (report, id, term = 'current') => {
  const row = report?.accounts.find(item => item.id === id)
  return row?.quality === 'reported' && row[term]?.status === 'reported' && /^-?\d+(?:\.\d+)?$/.test(row[term].value)
    ? { value: Number(row[term].value), currency: row.currency } : null
}
const usable = metric => metric && ['success', 'stale'].includes(metric.status) ? metric : null
const result = (value, reason) => value === null ? { value: null, reason } : { value, reason: null }
const over = (numerator, denominator, multiplier, reason) => !numerator || !denominator || numerator.currency !== denominator.currency
  ? result(null, 'account-not-provided') : result(denominator.value > 0 ? numerator.value / denominator.value * multiplier : null, reason)

export function companyMetrics(fundamentals, financials) {
  const metrics = Object.fromEntries(fundamentals.metrics.map(metric => [metric.id, metric]))
  const receipt = fundamentals.metrics.find(metric => metric.receipt)?.receipt.id
  const annual = receipt ? financials.years.find(report => report.receipt?.id === receipt) : null
  const issuer = usable(fundamentals.market?.issuer)
  const cap = issuer ? { value: Number(issuer.value), currency: fundamentals.market.currency } : null
  const capReason = fundamentals.market?.issuer?.coverageReason ?? fundamentals.market?.issuer?.reason ?? 'market-observation-unavailable'
  const valuation = (denominator, reason) => !cap ? result(null, capReason) : over(cap, denominator, 1, reason)
  // Income figures must come from a verified full year, exactly as for PER and ROE.
  const unverified = result(null, 'annual-income-period-unverified')
  const verified = id => hasAnnualPeriod(annual, id)
  const net = reported(annual, 'netIncome'), revenue = reported(annual, 'revenue')
  const assets = reported(annual, 'assets'), opening = reported(annual, 'assets', 'previous')
  const average = assets && opening && assets.currency === opening.currency
    ? { value: (assets.value + opening.value) / 2, currency: assets.currency } : null
  const interim = financials.interim
  const trailing = id => {
    const row = interim?.metrics.find(item => item.id === id)
    return row?.trailingTwelveMonths != null ? { value: Number(row.trailingTwelveMonths), currency: row.currency } : null
  }
  const trailingReason = !interim ? 'interim-unavailable' : interim.trailingReason ?? 'account-not-provided'
  const flow = id => { const item = reported(annual, id); return result(item?.value ?? null, 'account-not-provided') }
  const capex = [reported(annual, 'propertyPlantEquipmentAcquisitions'), reported(annual, 'intangibleAcquisitions')]
  // A trailing figure is built on the annual one, so it needs the same verified year.
  const trailingValuation = (id, reason) => !trailing(id) ? result(null, trailingReason)
    : !verified(id) ? unverified : valuation(trailing(id), reason)
  return {
    fiscalYear: annual?.year ?? null,
    psr: !annual ? result(null, 'annual-report-unavailable') : !verified('revenue') ? unverified : valuation(revenue, 'nonpositive-revenue'),
    ttmPer: trailingValuation(interim?.scope === 'OFS' ? 'netIncome' : 'parentNetIncome', 'nonpositive-net-income'),
    ttmPsr: trailingValuation('revenue', 'nonpositive-revenue'),
    netMargin: over(net, revenue, 100, 'nonpositive-revenue'),
    roa: verified('netIncome') ? over(net, average, 100, 'nonpositive-average-assets') : unverified,
    operatingCashFlow: flow('operatingCashFlow'),
    capex: result(capex.every(Boolean) ? capex.reduce((total, item) => total + Math.abs(item.value), 0) : null, 'account-not-provided'),
  }
}
