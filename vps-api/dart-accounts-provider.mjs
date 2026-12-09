import { invalidResponse, isDay } from './public-provider.mjs'

const accounts = {
  revenue: ['IS', ['ifrs-full_Revenue', 'ifrs_Revenue'], ['매출액', '영업수익']],
  operatingIncome: ['IS', ['dart_OperatingIncomeLoss'], ['영업이익', '영업이익(손실)', '영업손익']],
  netIncome: ['IS', ['ifrs-full_ProfitLoss', 'ifrs_ProfitLoss'], ['당기순이익', '당기순이익(손실)', '당기순손익', '분기순이익', '반기순이익']],
  parentNetIncome: ['IS', ['ifrs-full_ProfitLossAttributableToOwnersOfParent', 'ifrs_ProfitLossAttributableToOwnersOfParent'],
    ['지배기업 소유주 귀속 당기순이익', '지배기업의 소유주에게 귀속되는 당기순이익', '지배기업의 소유주에게 귀속되는 당기순이익(손실)']],
  assets: ['BS', ['ifrs-full_Assets', 'ifrs_Assets'], ['자산총계']],
  liabilities: ['BS', ['ifrs-full_Liabilities', 'ifrs_Liabilities'], ['부채총계']],
  equity: ['BS', ['ifrs-full_Equity', 'ifrs_Equity'], ['자본총계']],
  parentEquity: ['BS', ['ifrs-full_EquityAttributableToOwnersOfParent', 'ifrs_EquityAttributableToOwnersOfParent'],
    ['지배기업 소유주지분', '지배기업 소유주 귀속 자본', '지배기업의 소유주에게 귀속되는 자본']],
  openingParentEquity: ['SCE', ['dart_EquityAtBeginningOfPeriod'], ['기초자본', '기초 자본']],
  openingEquity: ['SCE', ['dart_EquityAtBeginningOfPeriod'], ['기초자본', '기초 자본']],
  operatingCashFlow: ['CF', ['ifrs-full_CashFlowsFromUsedInOperatingActivities', 'ifrs_CashFlowsFromUsedInOperatingActivities'],
    ['영업활동현금흐름', '영업활동으로 인한 현금흐름']],
  propertyPlantEquipmentAcquisitions: ['CF', ['ifrs-full_PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities',
    'ifrs_PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities'], ['유형자산의 취득', '유형자산 취득']],
  intangibleAcquisitions: ['CF', ['ifrs-full_PurchaseOfIntangibleAssetsClassifiedAsInvestingActivities',
    'ifrs_PurchaseOfIntangibleAssetsClassifiedAsInvestingActivities'], ['무형자산의 취득', '무형자산 취득']],
}

const standardIds = new Set(Object.values(accounts).flatMap(([, ids]) => ids))
const compact = text => text.replace(/\s+/g, '')
const parentMember = '자본[member]|지배기업소유주지분'
const parentEquityMembers = new Set([
  parentMember,
  '자본[구성요소]|지배기업의소유주에게귀속되는지분[구성요소]',
  '자본[member]|지배기업소유주지분합계',
  '자본[member]|지배기업소유주지분|지배기업소유주지분합계',
  '자본[member]|지배기업의소유주에게귀속되는자본',
])

const dateInLabel = /(?<!\d)(\d{4})([./-])(\d{1,2})\2(\d{1,2})\.?(?!\d)/g

export function dartOpeningDate(name) {
  if (typeof name !== 'string') return undefined
  const label = compact(name)
  const dates = [...label.matchAll(dateInLabel)]
  // A year without a full date cannot establish the fiscal opening day.
  if (!dates.length) return /\d{4}/.test(label) ? null : undefined
  if (dates.length !== 1) return null
  const [, year, , month, day] = dates[0]
  const date = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-')
  return isDay(date) ? date : null
}
const missing = reason => ({ value: null, status: reason === 'not-provided' ? 'missing' : 'invalid', reason })

function amount(raw) {
  if (raw == null || (typeof raw === 'string' && ['', '-'].includes(raw.trim()))) return missing('not-provided')
  if (typeof raw !== 'string' || !/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw.trim()))
    return missing('invalid-amount')
  return { value: raw.trim().replaceAll(',', '').replace(/^\+/, ''), status: 'reported', reason: null }
}

function periodAmounts(row, period) {
  if (row.sj_div === 'BS') return { basis: 'point-in-time', current: amount(row.thstrm_amount), previous: amount(row.frmtrm_amount) }
  if (period === 'annual') return { basis: 'annual', current: amount(row.thstrm_amount), previous: amount(row.frmtrm_amount) }
  const income = ['IS', 'CIS'].includes(row.sj_div)
  const comparable = row.sj_div !== 'SCE'
  const useFallback = !income || period === 'q1'
  const accumulated = (primary, fallback) => {
    const result = amount(primary)
    return result.status === 'missing' && useFallback ? amount(fallback) : result
  }
  return {
    basis: 'year-to-date',
    current: accumulated(row.thstrm_add_amount, row.thstrm_amount),
    previous: comparable
      ? accumulated(row.frmtrm_add_amount, row.frmtrm_q_amount)
      : missing('period-not-comparable'),
    ...(income && { reportedQuarter: { current: amount(row.thstrm_amount), previous: amount(row.frmtrm_q_amount) } }),
  }
}

function classify(row, [statement, ids, aliases], id, date, annualOpening) {
  if (row.sj_div !== statement && !(statement === 'IS' && row.sj_div === 'CIS')) return 0
  const detail = compact(row.account_detail ?? '')
  if (statement === 'SCE') {
    if (date === null) return 0
    const parentSubtotal = annualOpening ? parentEquityMembers.has(detail) : detail === parentMember
    if (id === 'openingEquity' ? detail !== '자본[member]' : !parentSubtotal) return 0
  } else if (detail && detail !== '-') return 0
  const sectionRank = row.sj_div === 'CIS' ? 0 : 1
  if (ids.includes(row.account_id)) return 4 + sectionRank
  if (standardIds.has(row.account_id) || /^ifrs(?:-full)?_/.test(row.account_id)) return 0
  const name = compact(row.account_nm)
  const label = date ? name.replace(dateInLabel, '').replace(/[()]/g, '') : name
  return aliases.some(alias => compact(alias) === label) ? 2 + sectionRank : 0
}

function normalizedAccount(id, rule, rows, period, scope, fiscalStart) {
  const basis = rule[0] === 'BS' ? 'point-in-time'
    : rule[0] === 'SCE' ? 'opening-balance' : period === 'annual' ? 'annual' : 'year-to-date'
  const empty = { id, statement: rule[0], basis, original: null, mapping: null, currency: null, unit: null }
  const unavailable = reason => ({ ...empty, quality: reason === 'not-provided' ? 'missing' : 'invalid',
    reason, current: missing(reason), previous: missing(reason) })
  if (scope === 'CFS' && id === 'openingEquity') return unavailable('scope-not-applicable')
  if (scope === 'OFS' && ['parentNetIncome', 'parentEquity', 'openingParentEquity'].includes(id))
    return unavailable('scope-not-applicable')
  let rank = 0
  let selectedTier = 0
  let candidates = []
  const annualOpening = rule[0] === 'SCE' && period === 'annual'
  for (const row of rows) {
    const date = annualOpening ? dartOpeningDate(row.account_nm) : undefined
    if (date && date !== fiscalStart) continue
    const scored = classify(row, rule, id, date, annualOpening)
    if (!scored) continue
    const values = periodAmounts(row, period)
    const currency = typeof row.currency === 'string' && /^[A-Z]{3}$/.test(row.currency) ? row.currency : null
    // A valid current balance takes precedence over all presentation-only rows.
    const balanceTier = !annualOpening || (values.current.status === 'reported' && currency) ? 6
      : values.current.status !== 'missing' ? 4 : values.previous.status === 'reported' ? 2 : 0
    const tier = balanceTier + (date ? 1 : 0)
    if (tier < selectedTier || (tier === selectedTier && scored < rank)) continue
    if (tier > selectedTier || scored > rank) candidates = []
    selectedTier = tier
    rank = scored
    if (rule[0] === 'SCE') {
      values.basis = 'opening-balance'
      if (date) values.asOf = date
    }
    candidates.push({ id, statement: row.sj_div, ...values, currency, unit: currency ? 'currency-unit' : null,
      original: { accountId: row.account_id || null, name: row.account_nm, detail: row.account_detail || null },
      mapping: rank >= 4 ? 'standard-id' : 'exact-alias' })
  }
  if (!candidates.length) return unavailable('not-provided')
  const first = (annualOpening && candidates.find(candidate => candidate.previous.status !== 'missing')) || candidates[0]
  const fields = ({ currency, current, previous, reportedQuarter }) =>
    JSON.stringify([currency, current, annualOpening ? null : previous, reportedQuarter])
  if (candidates.some(candidate => fields(candidate) !== fields(first) ||
      (annualOpening && candidate.previous.status !== 'missing' &&
        JSON.stringify(candidate.previous) !== JSON.stringify(first.previous)))) return unavailable('conflicting-accounts')
  const reason = !first.currency ? 'currency-not-provided' : first.current.reason
  return { ...first, quality: reason === null ? 'reported' : reason === 'not-provided' ? 'missing' : 'invalid', reason }
}

// The summary API that carries fiscal periods labels every income statement 'IS' (guide: BS or IS only), while the full
// statements may present it as a comprehensive income statement. Same receipt and scope, so the same period applies.
export const incomePeriodFor = (periods, statement) => periods?.[statement] ?? (statement === 'CIS' ? periods?.IS : undefined)

export function fullAnnualPeriod(period) {
  if (!isDay(period?.start) || !isDay(period?.end)) return false
  const days = (Date.parse(period.end) - Date.parse(period.start)) / 86_400_000 + 1
  return [365, 366].includes(days)
}

export function prepareDartAccounts(rows, { corpCode, year, period, reportCode, scope }) {
  let receipt
  const receipts = new Set()
  let current = []
  for (const row of rows) {
    if (row?.corp_code !== corpCode || row.bsns_year !== year || row.reprt_code !== reportCode ||
        (row.fs_div != null && row.fs_div !== scope) || typeof row.rcept_no !== 'string' || !/^\d{14}$/.test(row.rcept_no) ||
        !['IS', 'CIS', 'BS', 'CF', 'SCE'].includes(row.sj_div) || typeof row.account_nm !== 'string' ||
        (row.account_id != null && typeof row.account_id !== 'string') ||
        (row.account_detail != null && typeof row.account_detail !== 'string')) throw invalidResponse()
    // Compare complete report versions. Older receipts cannot fill gaps in the newest filing.
    receipts.add(row.rcept_no)
    if (receipt === undefined || row.rcept_no > receipt) {
      receipt = row.rcept_no
      current = []
    }
    if (row.rcept_no === receipt) current.push(row)
  }
  const earlierReceipts = [...receipts].filter(id => id !== receipt).sort()
  return { receipt, normalize({ fiscalEnd, incomePeriods } = {}) {
    const netId = scope === 'OFS' ? 'netIncome' : 'parentNetIncome'
    const net = normalizedAccount(netId, accounts[netId], current, period, scope)
    const incomePeriod = incomePeriodFor(incomePeriods, net.statement)?.current
    const opening = fullAnnualPeriod(incomePeriod) && incomePeriod.end === fiscalEnd ? incomePeriod.start : undefined
    const normalized = Object.entries(accounts).map(([id, rule]) =>
      id === netId ? net : normalizedAccount(id, rule, current, period, scope, opening))
    const parentEquity = normalized.find(account => account.id === 'parentEquity')
    return { receipt, accounts: [...normalized, { ...parentEquity, id: 'closingParentEquity', sameBalanceAs: 'parentEquity' }],
      rowCount: current.length, earlierReceipts }
  } }
}

export function normalizeDartAccounts(rows, options) {
  return prepareDartAccounts(rows, options).normalize(options)
}

export function dartFiscalDates(rows, { receipt, stockCode, year, reportCode, scope }) {
  const matches = rows.filter(row => row?.rcept_no === receipt && row.stock_code === stockCode &&
    row.bsns_year === year && row.reprt_code === reportCode && row.fs_div === scope)
  const dates = new Set(matches.flatMap(row => {
    if (row.sj_div !== 'BS' || typeof row.thstrm_dt !== 'string') return []
    const date = /^\s*(\d{4}[.-]\d{2}[.-]\d{2})(?:\s*현재)?\s*$/.exec(row.thstrm_dt)?.[1].replaceAll('.', '-')
    return isDay(date) ? [date] : []
  }))
  const fiscalEnd = dates.size === 1 ? [...dates][0] : null
  const bounds = raw => {
    if (typeof raw !== 'string') return null
    const matched = /^\s*(\d{4}[.-]\d{2}[.-]\d{2})\s*[~～]\s*(\d{4}[.-]\d{2}[.-]\d{2})\s*$/.exec(raw)
    if (!matched) return null
    const [start, end] = matched.slice(1).map(date => date.replaceAll('.', '-'))
    return isDay(start) && isDay(end) && start <= end ? { start, end } : null
  }
  const incomePeriods = {}
  for (const statement of ['IS', 'CIS']) {
    const current = new Set()
    const previous = new Set()
    for (const row of matches) {
      if (row.sj_div !== statement) continue
      const currentBounds = bounds(row.thstrm_dt)
      const previousBounds = bounds(row.frmtrm_dt)
      if (currentBounds) current.add(JSON.stringify(currentBounds))
      if (previousBounds) previous.add(JSON.stringify(previousBounds))
    }
    if (current.size === 1) incomePeriods[statement] = { current: JSON.parse([...current][0]),
      previous: previous.size === 1 ? JSON.parse([...previous][0]) : null }
  }
  return { fiscalEnd, incomePeriods }
}
