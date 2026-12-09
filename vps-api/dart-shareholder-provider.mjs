// OPEN DART share count, dividend and treasury-stock rows from periodic reports. Only exact documented labels are read;
// anything unrecognised stays null. Cancellation comes from the cancellation column, never from a falling balance.
import { isDay } from './public-provider.mjs'

const compact = value => typeof value === 'string' ? value.replace(/\s+/g, '') : ''
// DART writes '-' for "none" in these tables; an absent or unreadable cell is unknown.
const quantity = value => {
  const text = compact(value).replaceAll(',', '')
  return text === '-' ? 0 : /^\d{1,15}$/.test(text) ? Number(text) : null
}
const decimalText = value => {
  const text = compact(value).replaceAll(',', '')
  return /^-?\d{1,18}(?:\.\d{1,6})?$/.test(text) ? text : null
}
const filed = id => {
  const day = typeof id === 'string' && /^\d{14}$/.test(id) ? id.slice(0, 8).replace(/^(....)(..)(..)$/, '$1-$2-$3') : null
  return day && isDay(day) ? day : null
}
function envelope(rows, corpCode) {
  const own = rows.filter(row => row?.corp_code === corpCode)
  const receipts = new Set(own.map(row => row.rcept_no))
  const receiptId = receipts.size === 1 ? [...receipts][0] : null
  return own.length && filed(receiptId) ? { own, receiptId, publishedOn: filed(receiptId) } : null
}

export const parseShareCounts = (rows, corpCode) => readShareCounts(rows, corpCode).shares

// `reason` separates a report that leaves the share table out (quarterly reports may) from one that cannot be trusted.
export function readShareCounts(rows, corpCode) {
  const fail = reason => ({ shares: null, reason })
  const mine = rows.filter(item => item?.corp_code === corpCode)
  if (rows.length && !mine.length) return fail('issuer-mismatch')
  if (mine.every(item => ['', '-'].includes(compact(item.istc_totqy)))) return fail('not-published')
  const report = envelope(rows, corpCode)
  if (!report) return fail('receipt-unverified')
  const row = (...labels) => {
    const matches = report.own.filter(item => labels.includes(compact(item.se)))
    return matches.length === 1 ? matches[0] : null
  }
  const common = row('보통주', '보통주식'), preferred = row('우선주', '우선주식'), total = row('합계')
  if (!common || !total) return fail('share-class-unmapped')
  const issued = { common: quantity(common.istc_totqy), preferred: preferred ? quantity(preferred.istc_totqy) : 0, total: quantity(total.istc_totqy) }
  // A total that is not common + preferred means another share class exists.
  if (!issued.common || issued.preferred === null || issued.total !== issued.common + issued.preferred) return fail('count-unverified')
  const asOf = common.stlm_dt
  if (!isDay(asOf) || asOf > report.publishedOn) return fail('basis-date-unverified')
  return { shares: { receiptId: report.receiptId, publishedOn: report.publishedOn, asOf, ...issued, treasuryCommon: quantity(common.tesstk_co) }, reason: null }
}

const dividendLabels = {
  '주당현금배당금(원)': 'perShare', '현금배당금총액(백만원)': 'totalMillion', '현금배당수익률(%)': 'yieldPercent',
  '(연결)현금배당성향(%)': 'payoutConsolidated', '(별도)현금배당성향(%)': 'payoutSeparate',
}

export function parseDividends(rows, corpCode, year) {
  const report = envelope(rows, corpCode)
  if (!report) return null
  const years = [0, 1, 2].map(offset => ({ year: String(Number(year) - offset), perShare: null, totalMillion: null,
    yieldPercent: null, payoutConsolidated: null, payoutSeparate: null }))
  const seen = new Set()
  for (const row of report.own) {
    const field = dividendLabels[compact(row.se)]
    // Per-share figures are read for common shares only.
    if (!field || !['', '-', '보통주', '보통주식'].includes(compact(row.stock_knd))) continue
    if (seen.has(field)) { years.forEach(item => { item[field] = null }); continue }
    seen.add(field)
    ;[row.thstrm, row.frmtrm, row.lwfr].forEach((value, index) => { years[index][field] = decimalText(value) })
  }
  return seen.size ? { receiptId: report.receiptId, publishedOn: report.publishedOn, year, years } : null
}

export function parseTreasury(rows, corpCode, year) {
  const report = envelope(rows, corpCode)
  if (!report) return null
  const totals = report.own.filter(row => compact(row.acqs_mth1) === '총계' && ['보통주', '보통주식'].includes(compact(row.stock_knd)))
  if (totals.length !== 1) return null
  const row = totals[0]
  return { receiptId: report.receiptId, publishedOn: report.publishedOn, year, acquired: quantity(row.change_qy_acqs),
    disposed: quantity(row.change_qy_dsps), cancelled: quantity(row.change_qy_incnr), held: quantity(row.trmend_qy) }
}
