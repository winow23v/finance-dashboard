import { fetchMemberApi, memberDataEpoch } from './memberTransport'
import { createRequestCache } from './requestCache.ts'
import { readKrxStockHistory } from './stockHistoryCache'

export const fundamentalDefinitions = {
  per: { label: 'PER', unit: 'multiple', calculation: '발행사 전체 시가총액 ÷ 연간 순이익' },
  pbr: { label: 'PBR', unit: 'multiple', calculation: '발행사 전체 시가총액 ÷ 기말 자본' },
  roe: { label: 'ROE', unit: 'percent', calculation: '연간 순이익 ÷ 기초·기말 평균 자본 × 100' },
  fcf: { label: 'FCF', unit: 'currency', calculation: '영업현금흐름 − 유형자산 취득 − 무형자산 취득' },
  revenueGrowth: { label: '매출 성장률', unit: 'percent', calculation: '(연간 매출 − 전년 비교 가능 매출) ÷ 전년 매출 × 100' },
  operatingMargin: { label: '영업이익률', unit: 'percent', calculation: '영업이익 ÷ 매출 × 100' },
  debtRatio: { label: '부채비율', unit: 'percent', calculation: '총부채 ÷ 총자본 × 100' },
  fcfMargin: { label: 'FCF Margin', unit: 'percent', calculation: 'FCF ÷ 매출 × 100' },
} as const
export type FundamentalId = keyof typeof fundamentalDefinitions
export type FundamentalAccess = 'admin' | 'member' | 'guest'
type MetricStatus = 'success' | 'stale' | 'missing-data' | 'not-calculable' | 'unverified' | 'partial-coverage' | 'not-applicable'
export type FundamentalMetric = {
  id: FundamentalId; value: string | null; unit: 'multiple' | 'percent' | 'currency'; currency: string | null
  status: MetricStatus; reason: string | null; fiscalEnd: string | null; marketDate: string | null
  scope: 'CFS' | 'OFS' | null; basis: string | null; formula: string; formulaVersion: string
  receipt: { id: string; filedAt: string; url?: string } | null
  sources: { financial: { name: string; url: string } | null; financialCollectedAt: string | null; market: string[] }
  calculatedAt: string; coverageReason?: string | null
}
export type Fundamentals = { version: '1'; mode: 'observed'; evaluationDate: string; calculatedAt: string; metrics: FundamentalMetric[]; mappingReason?: string | null }

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 512
const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
const timestamp = (value: unknown): value is string => typeof value === 'string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value))
const nullableDate = (value: unknown) => value === null || date(value)
const nullableText = (value: unknown) => value === null || text(value)
const safeSource = (value: unknown) => value === null || record(value) && text(value.name)
  && typeof value.url === 'string' && /^https:\/\/opendart\.fss\.or\.kr\/(?:[^\s]*)$/.test(value.url)
const metricStatuses: readonly string[] = ['success', 'stale', 'missing-data', 'not-calculable', 'unverified', 'partial-coverage', 'not-applicable']

export function parseFundamentals(value: unknown, symbol: string): Fundamentals {
  const fail = () => { throw new Error('Invalid fundamentals response') }
  if (!record(value) || value.version !== '1' || value.mode !== 'observed' || !date(value.evaluationDate)
    || !timestamp(value.calculatedAt) || !Array.isArray(value.metrics) || value.metrics.length !== 8) return fail()
  if (value.mapping !== null && (!record(value.mapping) || !record(value.mapping.issue) || value.mapping.issue.symbol !== symbol)) return fail()
  const verifiedIssuer = record(value.mapping) && value.mapping.status === 'exact-code' && record(value.mapping.issuer)
    && typeof value.mapping.issuer.corpCode === 'string' && /^\d{8}$/.test(value.mapping.issuer.corpCode)
  const seen = new Set<string>()
  for (const metric of value.metrics) {
    if (!record(metric) || typeof metric.id !== 'string' || !Object.hasOwn(fundamentalDefinitions, metric.id) || seen.has(metric.id)) return fail()
    seen.add(metric.id)
    const id = metric.id as FundamentalId
    if (metric.unit !== fundamentalDefinitions[id].unit || !metricStatuses.includes(String(metric.status))
      || !(metric.value === null || typeof metric.value === 'string' && /^-?\d{1,80}(?:\.\d{1,40})?$/.test(metric.value))
      || metric.status === 'success' && metric.value === null
      || !nullableText(metric.reason) || !nullableText(metric.basis) || !text(metric.formula) || metric.formulaVersion !== '1'
      || !nullableDate(metric.fiscalEnd) || !nullableDate(metric.marketDate) || !['CFS', 'OFS', null].includes(metric.scope as string | null)
      || !(metric.currency === null || typeof metric.currency === 'string' && /^[A-Z]{3}$/.test(metric.currency))
      || !timestamp(metric.calculatedAt) || !record(metric.sources) || !safeSource(metric.sources.financial)
      || !(metric.sources.financialCollectedAt === null || timestamp(metric.sources.financialCollectedAt))
      || !Array.isArray(metric.sources.market) || !metric.sources.market.every(text)
      || !(metric.receipt === null || record(metric.receipt) && typeof metric.receipt.id === 'string' && /^\d{14}$/.test(metric.receipt.id)
        && date(metric.receipt.filedAt) && metric.receipt.filedAt <= value.evaluationDate)) return fail()
    if ((metric.status === 'success' || metric.status === 'stale') && metric.value !== null
      && (!verifiedIssuer || !date(metric.fiscalEnd) || !['CFS', 'OFS'].includes(String(metric.scope))
        || !record(metric.receipt) || !date(metric.receipt.filedAt) || !record(metric.sources.financial) || !timestamp(metric.sources.financialCollectedAt)
        || metric.fiscalEnd > metric.receipt.filedAt
        || ['per', 'pbr'].includes(id) && metric.marketDate !== value.evaluationDate
        || metric.unit === 'currency' && metric.currency === null)) return fail()
  }
  // Trend arrays can mix CFS/OFS. They are deliberately not presented as a comparable time series.
  const mappingReason = record(value.mapping) && text(value.mapping.reason) ? value.mapping.reason : null
  return { version: '1', mode: 'observed', evaluationDate: value.evaluationDate,
    calculatedAt: value.calculatedAt, metrics: value.metrics as FundamentalMetric[], mappingReason }
}

export class FundamentalsApiError extends Error {
  constructor(readonly status: number, readonly code?: string) { super('Fundamentals request failed') }
}
// One answer per stock and evaluation day, shared by the ratio section, the compare screen and reopening either. The
// statements behind it change with a filing, so a short reuse is enough; failures are never stored.
const answers = createRequestCache<Fundamentals>(16, 5 * 60_000)
/** `revision` changes on a manual refresh or retry, which reads again. */
export async function getStockFundamentals(symbol: string, signal: AbortSignal, revision = '') {
  const history = await readKrxStockHistory(symbol)
  const asOf = history.quote?.tradingDate
  if (!asOf || asOf !== history.history.bars.at(-1)?.tradingDate) throw new FundamentalsApiError(422, 'CONFIRMED_MARKET_DATE_UNAVAILABLE')
  signal.throwIfAborted()
  // The shared request has its own timeout: one caller leaving must not cancel it for the others.
  const value = await answers.load(JSON.stringify([memberDataEpoch(), symbol, asOf, revision]), () => getFundamentals(symbol, new AbortController().signal, asOf))
  signal.throwIfAborted()
  return value
}
export async function getFundamentals(symbol: string, signal: AbortSignal, asOf?: string): Promise<Fundamentals> {
  if (!/^[0-9A-Z]{6}$/.test(symbol)) throw new Error('Invalid KR symbol')
  if (asOf !== undefined && !date(asOf)) throw new Error('Invalid fundamental evaluation date')
  const response = await fetchMemberApi('/api/v1/financials/kr/' + encodeURIComponent(symbol) + '/fundamentals'
    + (asOf ? '?' + new URLSearchParams({ asOf }) : ''), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  })
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null)
    throw new FundamentalsApiError(response.status, record(body) && typeof body.code === 'string' ? body.code : undefined)
  }
  const data = parseFundamentals(await response.json(), symbol)
  if (asOf && data.evaluationDate !== asOf) throw new Error('Fundamental evaluation date mismatch')
  return data
}

export function fundamentalsErrorMessage(error: unknown) {
  if (!(error instanceof FundamentalsApiError)) return '재무비율의 응답 또는 연결을 확인하지 못했습니다.'
  if (error.code === 'CONFIRMED_MARKET_DATE_UNAVAILABLE') return '최근 확정 시세 기준일을 확인하지 못해 재무비율을 평가할 수 없습니다.'
  if (error.code === 'DART_FINANCIAL_SAMPLE_NOT_FOUND') return '이 종목은 현재 재무비율 제공 대상에 포함되지 않습니다. 샘플 종목만 지원합니다.'
  if (error.status === 401) return '로그인이 필요합니다. 로그인 상태를 다시 확인해 주세요.'
  if (error.code === 'MEMBER_NOT_APPROVED') return '승인된 회원 계정이 필요합니다.'
  if (error.status === 403) return '이 계정으로는 재무비율을 조회할 수 없습니다.'
  if (error.status === 404) return '재무비율 API가 활성화되어 있지 않거나 이 경로를 제공하지 않습니다.'
  if (error.status === 429) return '조회 요청 한도에 도달했습니다. 잠시 후 다시 확인해 주세요.'
  if (error.code === 'FUNDAMENTAL_EVALUATION_BUSY') return '재무비율 계산 요청이 많습니다. 잠시 후 다시 확인해 주세요.'
  if (error.code === 'DART_FINANCIAL_CACHE_UNAVAILABLE') return '저장된 재무자료를 읽을 수 없습니다. 서버의 재무 캐시 상태를 확인해야 합니다.'
  return '재무비율 자료를 읽지 못했습니다. 기존 재무·시세 캐시가 필요합니다.'
}

const reasons: Record<string, string> = {
  'annual-report-unavailable': '연간 재무보고서 미확보', 'account-not-provided': '계산에 필요한 계정 미제공',
  'account-normalization-failed': '원계정 정규화 검증 실패', 'issuer-mapping-unverified': '종목과 공시 기업의 연결 미확인',
  'issuer-issue-set-unverified': '발행사의 전체 주식 종류·주식수 범위 미검증',
  'issuer-market-cap-incomplete': '발행사 전체 시가총액 자료 부족', 'market-observation-unavailable': '기준일 시세 미확보',
  'market-date-mismatch': '시세와 평가 기준일 불일치', 'nonpositive-net-income': '연간 순이익이 0 이하',
  'nonpositive-equity': '자본이 0 이하', 'nonpositive-average-equity': '기초·기말 평균 자본이 0 이하',
  'nonpositive-revenue': '매출이 0 이하', 'nonpositive-prior-revenue': '전년 비교 매출이 0 이하',
  'financial-insurance-sector': '금융·보험업에 적용하지 않는 지표', 'sector-unverified': '업종 분류 미확인',
  'financial-snapshot-expired': '재무자료 갱신 지연', 'comparative-fiscal-period-unverified': '전년과 비교 가능한 연간 기간 미확인',
  'annual-income-period-unverified': '연간 손익 기간 미확인', 'opening-equity-date-mismatch': '기초 자본 기준일 불일치',
  'account-scope-or-statement-mismatch': '연결·별도 또는 재무제표 종류 불일치', 'currency-mismatch': '계산 계정의 통화 불일치',
  'annual-report-not-verified-as-of': '평가 기준일까지 확인된 연간 공시 미확보',
  'annual-report-filing-date-unverified': '공시 발표일 미확인', 'annual-report-receipt-unverified': '공시 접수번호 미확인',
  'conflicting-annual-report': '동일 연도 공시 내용 충돌', 'duplicate-capex-source': '유형·무형자산 취득 원계정 중복',
  'duplicate-account': '원계정 중복', 'account-period-incompatible': '계정의 연간·시점 기간 불일치',
  'market-source-unverified': '시세 출처 미검증', 'verified-market-cap-inputs-unavailable': '시가총액 계산 근거 미확보',
}
const coverageReasons: Record<string, string> = {
  'issuer-not-registered': '발행사 범위 등록 파일에 이 종목이 없습니다',
  'issuer-validation-expired': '발행사 범위 검증 유효기간이 만료되었습니다(운영자 재검증 필요)',
  'issuer-evidence-incomplete': '발행사 검증 근거(공시 접수번호·GDR 등)가 불완전하거나 충돌합니다',
  'issuer-claim-conflict': '발행사 범위 등록이 다른 항목과 충돌합니다',
  'listed-shares-changed-or-unverified': '상장주식수가 등록 시점과 달라졌거나 검증되지 않았습니다',
  'market-observation-unavailable': '기준일 시세·종목 정보를 확인하지 못했습니다',
}
export function fundamentalReason(metric: FundamentalMetric) {
  const detail = metric.coverageReason ? coverageReasons[metric.coverageReason] : null
  if (detail && metric.reason === 'issuer-issue-set-unverified') return detail
  return metric.reason ? reasons[metric.reason] ?? '계산 근거 검증 미완료' : metric.status === 'success' ? null : '자료 또는 계산 근거 미확보'
}

export function formatFundamentalValue(metric: FundamentalMetric) {
  if (!['success', 'stale'].includes(metric.status) || metric.value === null) return 'N/A'
  const [integer, fraction] = metric.value.split('.')
  const digits = fraction && /^00/.test(fraction) && /[1-9]/.test(fraction) ? fraction.search(/[1-9]/) + 2 : 2
  const formatted = new Intl.NumberFormat('ko-KR').format(BigInt(integer)) + (fraction ? '.' + fraction.slice(0, digits).padEnd(2, '0') : '')
  const sign = integer === '-0' ? '-' : ''
  return sign + formatted + (metric.unit === 'multiple' ? '배' : metric.unit === 'percent' ? '%' : ' ' + (metric.currency === 'KRW' ? '원' : metric.currency))
}

/** The tile figure: won amounts in 만·억·조, everything else as formatFundamentalValue. The exact value stays available in the basis. */
export function compactFundamentalValue(metric: FundamentalMetric) {
  if (!['success', 'stale'].includes(metric.status) || metric.value === null || metric.unit !== 'currency' || metric.currency !== 'KRW') return formatFundamentalValue(metric)
  const amount = Number(metric.value), size = Math.abs(amount)
  // A value that rounds up to the next unit (9,999.96억) is written in that unit.
  const unit = Math.round(size / 1e7) >= 100_000 ? [1e12, '조', 2] as const : Math.round(size / 1e4) >= 10_000 ? [1e8, '억', 1] as const : size >= 1e4 ? [1e4, '만', 0] as const : null
  if (unit) return (amount < 0 ? '-' : '') + (size / unit[0]).toLocaleString('ko-KR', { maximumFractionDigits: unit[2] }) + unit[1] + ' 원'
  return formatFundamentalValue(metric)
}
