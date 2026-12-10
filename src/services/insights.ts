// Contracts for stock-detail insight panels (investor flows, 8-question company analysis, US filings).
// The matching server routes are not deployed yet: until they are, requests 404 and the UI shows an
// explicit "not connected" state. Sample builds serve fixtures from src/mocks (dev/preview only).
import { isNumber, isRecord } from './apiFinanceService'
import { compactShares } from './financialNumbers'

const dateText = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)

export type FlowRow = { tradingDate: string; foreign: number; institution: number; individual: number; status?: 'provisional' | 'confirmed'; foreignMissing?: boolean }
// `unit` is 'shares' for share-count flows (Toss) and absent/'KRW' for amounts.
export type InvestorFlows = { symbol: string; source: string; collectedAt: string; currency: 'KRW'; unit?: 'shares' | 'KRW'; rows: FlowRow[] }
export function parseFlows(value: unknown): InvestorFlows {
  if (!isRecord(value) || typeof value.source !== 'string' || typeof value.collectedAt !== 'string' || !Array.isArray(value.rows)
    || !value.rows.every(row => isRecord(row) && dateText(row.tradingDate) && (row.foreign === null || isNumber(row.foreign)) && (row.institution === null || isNumber(row.institution)) && (row.individual === null || isNumber(row.individual)))) {
    throw new Error('Invalid investor flows')
  }
  // A missing (null) figure is never shown as a real zero: the row is marked provisional and dropped from sums by the consumers.
  value.rows = (value.rows as Record<string, unknown>[]).filter(row => row.foreign !== null && row.institution !== null)
  // A provisional same-day record has no individual figure; treat it as 0 in sums and mark the row.
  for (const row of value.rows as FlowRow[]) if ((row.individual as unknown) === null) { row.individual = 0; row.status = 'provisional' }
  return value as unknown as InvestorFlows
}

export type AnalysisMetric = { label: string; value: string; note?: string }
export type AnalysisQuestion = {
  id: number; title: string; status: 'available' | 'partial' | 'unavailable'
  summary: string; metrics: AnalysisMetric[]; reason?: string
}
export type AnnualPoint = { year: string; revenue: number | null; operatingIncome: number | null; netIncome: number | null; freeCashFlow: number | null }
export type CompanyAnalysis = {
  symbol: string; market: 'KR' | 'US'; currency: 'KRW' | 'USD'; asOf: string; collectedAt: string
  stale?: boolean; staleReason?: string // an older stored answer served while the provider refuses requests
  sources: { name: string; url: string }[]; questions: AnalysisQuestion[]; annual: AnnualPoint[]
  valuation: { per: number | null; pbr: number | null; psr: number | null; fairLow: number | null; fairHigh: number | null; price: number | null; basis: string
    ttmPer?: number | null; ttmPsr?: number | null; marketDate?: string | null; reason?: string | null } | null
  interim?: InterimResult
  interimStatus?: string
  annualYear?: string | null
  segments?: SegmentRevenue
}
// Filed segment revenue (OPEN DART XBRL). Shares are of the listed segments' sum before reconciling items.
export type SegmentRevenue = {
  basis: 'operating-segments' | 'revenue-disaggregation' | 'other'; basisLabel: string; scope: 'consolidated' | 'separate'
  year: string; fiscalEnd: string | null; period: { start: string; end: string }; receiptId: string; filedAt: string | null; shareBase: string
  rows: { name: string; revenue: number; operatingIncome: number | null; sharePercent: number | null; operatingMarginPercent: number | null; growthPercent: number | null }[]
  reconciling: { name: string; revenue: number | null; operatingIncome: number | null }[]
}
const nullableNumber = (value: unknown) => value === null || isNumber(value)
export function validSegments(value: unknown): value is SegmentRevenue {
  return isRecord(value) && ['operating-segments', 'revenue-disaggregation', 'other'].includes(value.basis as string)
    && ['consolidated', 'separate'].includes(value.scope as string) && typeof value.basisLabel === 'string' && typeof value.year === 'string'
    && typeof value.receiptId === 'string' && /^\d{14}$/.test(value.receiptId) && typeof value.shareBase === 'string'
    && isRecord(value.period) && dateText(value.period.start) && dateText(value.period.end)
    && Array.isArray(value.rows) && value.rows.length > 0 && value.rows.every(row => isRecord(row) && typeof row.name === 'string' && isNumber(row.revenue)
      && [row.operatingIncome, row.sharePercent, row.operatingMarginPercent, row.growthPercent].every(nullableNumber))
    && Array.isArray(value.reconciling) && value.reconciling.every(row => isRecord(row) && typeof row.name === 'string' && nullableNumber(row.revenue) && nullableNumber(row.operatingIncome))
}
export type InterimResult = {
  year: string; period: 'q1' | 'half' | 'q3'; fiscalEnd: string | null; scope: 'CFS' | 'OFS'; trailingReason: string | null
  metrics: { id: string; currency: string; quarter: string | null; yearToDate: string | null; yearOverYearPercent: number | null; trailingTwelveMonths: string | null }[]
}
// The interim block is optional: a malformed one is dropped without hiding the rest of the analysis.
function validInterim(value: unknown): value is InterimResult {
  const text = (item: unknown) => item === null || typeof item === 'string' && /^-?\d+(?:\.\d+)?$/.test(item)
  return isRecord(value) && typeof value.year === 'string' && ['q1', 'half', 'q3'].includes(value.period as string)
    && ['CFS', 'OFS'].includes(value.scope as string) && (value.fiscalEnd === null || dateText(value.fiscalEnd))
    && (value.trailingReason === null || typeof value.trailingReason === 'string') && Array.isArray(value.metrics)
    && value.metrics.every(row => isRecord(row) && typeof row.id === 'string' && typeof row.currency === 'string'
      && [row.quarter, row.yearToDate, row.trailingTwelveMonths].every(text) && (row.yearOverYearPercent === null || isNumber(row.yearOverYearPercent)))
}
export function parseAnalysis(value: unknown): CompanyAnalysis {
  if (!isRecord(value) || !dateText(value.asOf) || typeof value.collectedAt !== 'string' || !Array.isArray(value.questions) || !Array.isArray(value.annual)
    || !Array.isArray(value.sources) || (value.currency !== 'KRW' && value.currency !== 'USD')
    || !value.questions.every(item => isRecord(item) && isNumber(item.id) && typeof item.title === 'string' && typeof item.summary === 'string'
      && ['available', 'partial', 'unavailable'].includes(String(item.status)) && Array.isArray(item.metrics)
      && item.metrics.every(metric => isRecord(metric) && typeof metric.label === 'string' && typeof metric.value === 'string'))
    || !value.annual.every(row => isRecord(row) && typeof row.year === 'string' && [row.revenue, row.operatingIncome, row.netIncome, row.freeCashFlow].every(item => item === null || isNumber(item)))) {
    throw new Error('Invalid company analysis')
  }
  const analysis = value as unknown as CompanyAnalysis
  // Optional blocks: a malformed one is dropped without hiding the rest of the analysis.
  return { ...analysis, interim: validInterim(value.interim) ? analysis.interim : undefined, segments: validSegments(value.segments) ? analysis.segments : undefined }
}

export type UsFiling = { id: string; form: string; title: string; filedAt: string; url: string }
export type UsFilings = { symbol: string; source: string; collectedAt: string; filings: UsFiling[]; nextEarnings: string | null; stale?: boolean; staleReason?: string }
export function parseUsFilings(value: unknown): UsFilings {
  if (!isRecord(value) || typeof value.source !== 'string' || !Array.isArray(value.filings)
    || !value.filings.every(item => isRecord(item) && typeof item.id === 'string' && typeof item.form === 'string' && typeof item.title === 'string'
      && dateText(item.filedAt) && typeof item.url === 'string' && /^https:\/\/www\.sec\.gov\//.test(item.url))) throw new Error('Invalid SEC filings')
  return value as unknown as UsFilings
}

export { compactShares }

export function compactMoney(value: number, currency: 'KRW' | 'USD') {
  const abs = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  if (currency === 'KRW') {
    if (abs >= 1e12) return sign + (abs / 1e12).toLocaleString('ko-KR', { maximumFractionDigits: 2 }) + '조원'
    if (abs >= 1e8) return sign + Math.round(abs / 1e8).toLocaleString('ko-KR') + '억원'
    return sign + Math.round(abs).toLocaleString('ko-KR') + '원'
  }
  return sign + '$' + new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(abs)
}

const codeReasons: Record<string, string> = {
  ADMIN_REQUIRED: '재무 분석은 현재 관리자 계정에만 제공됩니다',
  MEMBER_NOT_APPROVED: '승인된 회원만 조회할 수 있습니다',
  OWNER_ONLY_MODE: '개인 전용 모드라 소유자 계정만 조회할 수 있습니다',
  US_FINANCIALS_UNAVAILABLE: '미국 재무(SEC XBRL) 연동 전',
  KRX_SECTORS_UNSUPPORTED: 'KRX 업종 데이터 서비스가 연결되어 있지 않습니다',
  INVESTOR_FLOWS_UNSUPPORTED: 'KRX 투자자별 매매동향 서비스가 연결되어 있지 않습니다',
  SEC_FINANCIALS_NOT_FOUND: 'SEC 10-K XBRL 재무 항목을 찾지 못했습니다',
  KR_FINANCIALS_UNAVAILABLE: '국내 재무 자료 수집 설정이 꺼져 있습니다',
  SEC_NOT_CONFIGURED: 'SEC EDGAR 연동 설정 대기 (운영자 연락처 설정 필요)',
  SEC_RATE_LIMITED: 'SEC 요청 한도 — 서버가 SEC 호출을 잠시 중단했습니다. 몇 분 뒤 다시 시도하세요',
  SEC_ACCESS_DENIED: 'SEC가 이 서버의 요청을 거부했습니다 (SEC_USER_AGENT 연락처 확인 필요)',
  SEC_ISSUER_NOT_FOUND: 'SEC에 등록된 발행사를 찾지 못했습니다',
  TOSS_DISABLED: '토스증권 Open API가 서버에서 비활성화되어 있습니다 (TOSS_API_ENABLED)',
  TOSS_NOT_CONFIGURED: '토스증권 Open API 인증정보가 서버에 설정되지 않았습니다',
  TOSS_AUTH_FAILED: '토스증권 인증에 실패했습니다 (키 확인 필요)',
  TOSS_FORBIDDEN: '토스증권이 요청을 거부했습니다 (서버 송신 IP 등록 확인 필요)',
  TOSS_RATE_LIMITED: '토스증권 요청 한도 — 잠시 후 다시 시도하세요',
  TOSS_UNAVAILABLE: '토스증권 API 응답 오류',
  TOSS_CIRCUIT_OPEN: '토스증권 API 오류가 반복되어 잠시 호출을 중단했습니다',
  TOSS_CONNECTION_ERROR: '토스증권 API에 연결하지 못했습니다',
  US_MARKET_NOT_CONFIGURED: '미국 시장 수집기가 연결되어 있지 않습니다',
}
export const codeReason = (code: string | undefined, fallback: string) => (code && codeReasons[code]) || fallback
