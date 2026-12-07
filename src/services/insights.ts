// Contracts for stock-detail insight panels (investor flows, 8-question company analysis, US filings).
// The matching server routes are not deployed yet: until they are, requests 404 and the UI shows an
// explicit "not connected" state. Sample builds serve fixtures from src/mocks (dev/preview only).
import { isNumber, isRecord } from './apiFinanceService'

const dateText = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)

export type FlowRow = { tradingDate: string; foreign: number; institution: number; individual: number }
export type InvestorFlows = { symbol: string; source: string; collectedAt: string; currency: 'KRW'; rows: FlowRow[] }
export function parseFlows(value: unknown): InvestorFlows {
  if (!isRecord(value) || typeof value.source !== 'string' || typeof value.collectedAt !== 'string' || !Array.isArray(value.rows)
    || !value.rows.every(row => isRecord(row) && dateText(row.tradingDate) && isNumber(row.foreign) && isNumber(row.institution) && isNumber(row.individual))) {
    throw new Error('Invalid investor flows')
  }
  return value as unknown as InvestorFlows
}

export type AnalysisMetric = { label: string; value: string; note?: string }
export type AnalysisQuestion = {
  id: number; title: string; status: 'available' | 'partial' | 'unavailable'
  summary: string; metrics: AnalysisMetric[]; reason?: string
}
export type AnnualPoint = { year: string; revenue: number; operatingIncome: number; netIncome: number; operatingCashFlow: number; freeCashFlow: number }
export type CompanyAnalysis = {
  symbol: string; market: 'KR' | 'US'; currency: 'KRW' | 'USD'; asOf: string; collectedAt: string
  sources: { name: string; url: string }[]; questions: AnalysisQuestion[]; annual: AnnualPoint[]
  valuation: { per: number | null; pbr: number | null; psr: number | null; fairLow: number | null; fairHigh: number | null; price: number | null; basis: string } | null
}
export function parseAnalysis(value: unknown): CompanyAnalysis {
  if (!isRecord(value) || !dateText(value.asOf) || typeof value.collectedAt !== 'string' || !Array.isArray(value.questions) || !Array.isArray(value.annual)
    || !Array.isArray(value.sources) || (value.currency !== 'KRW' && value.currency !== 'USD')
    || !value.questions.every(item => isRecord(item) && isNumber(item.id) && typeof item.title === 'string' && typeof item.summary === 'string'
      && ['available', 'partial', 'unavailable'].includes(String(item.status)) && Array.isArray(item.metrics)
      && item.metrics.every(metric => isRecord(metric) && typeof metric.label === 'string' && typeof metric.value === 'string'))
    || !value.annual.every(row => isRecord(row) && typeof row.year === 'string' && [row.revenue, row.operatingIncome, row.netIncome, row.operatingCashFlow, row.freeCashFlow].every(isNumber))) {
    throw new Error('Invalid company analysis')
  }
  return value as unknown as CompanyAnalysis
}

export type UsFiling = { id: string; form: string; title: string; filedAt: string; url: string }
export type UsFilings = { symbol: string; source: string; collectedAt: string; filings: UsFiling[]; nextEarnings: string | null }
export function parseUsFilings(value: unknown): UsFilings {
  if (!isRecord(value) || typeof value.source !== 'string' || !Array.isArray(value.filings)
    || !value.filings.every(item => isRecord(item) && typeof item.id === 'string' && typeof item.form === 'string' && typeof item.title === 'string'
      && dateText(item.filedAt) && typeof item.url === 'string' && /^https:\/\/www\.sec\.gov\//.test(item.url))) throw new Error('Invalid SEC filings')
  return value as unknown as UsFilings
}

export function compactMoney(value: number, currency: 'KRW' | 'USD') {
  const abs = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  if (currency === 'KRW') {
    if (abs >= 1e12) return sign + (abs / 1e12).toLocaleString('ko-KR', { maximumFractionDigits: 2 }) + '조원'
    return sign + Math.round(abs / 1e8).toLocaleString('ko-KR') + '억원'
  }
  return sign + '$' + new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(abs)
}
