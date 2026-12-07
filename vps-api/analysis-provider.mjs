// Maps the existing fundamentals calculation (fundamental-ratios-provider) into the 8-question
// analysis contract. It performs no financial arithmetic of its own beyond unit presentation, and it
// never invents valuation targets: fair-value ranges stay null without a documented basis.
import { ProviderError } from './public-provider.mjs'
import { buildUsAnalysis } from './edgar-financials-provider.mjs'

const unavailable = () => { throw new ProviderError(503, 'KR_FINANCIALS_UNAVAILABLE') }

const reasonText = {
  'account-not-provided': '공시에 해당 계정이 없습니다',
  'account-normalization-failed': '계정 값을 정규화하지 못했습니다',
  'annual-report-unavailable': '사업보고서 자료가 없습니다',
  'issuer-mapping-unverified': '종목-공시기업 매핑 미검증',
  'market-observation-unavailable': '기준일 시세 자료 없음',
  'market-date-mismatch': '시세 기준일이 평가일과 다름',
  'nonpositive-net-income': '순이익이 0 이하라 계산 불가',
  'nonpositive-equity': '자본이 0 이하라 계산 불가',
  'nonpositive-average-equity': '평균 자본이 0 이하라 계산 불가',
  'nonpositive-revenue': '매출이 0 이하라 계산 불가',
  'nonpositive-prior-revenue': '전년 매출이 0 이하라 계산 불가',
  'financial-insurance-sector': '금융·보험업은 이 지표가 적용되지 않습니다',
  'sector-unverified': '업종 분류 미검증',
  'comparative-fiscal-period-unverified': '비교 가능한 전년 회계기간 미검증',
  'annual-income-period-unverified': '연간 손익 기간 미검증',
  'issuer-issue-set-unverified': '발행사 전체 주식 구성 미검증',
  'duplicate-capex-source': '설비투자 계정 중복',
}
const reasonFor = metric => metric.reason ? reasonText[metric.reason] ?? metric.reason : null

function number(value) {
  const parsed = Number(value)
  return typeof value === 'string' && Number.isFinite(parsed) ? parsed : null
}
function compactWon(value) {
  const abs = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  return abs >= 1e12 ? sign + (abs / 1e12).toFixed(2) + '조원' : sign + Math.round(abs / 1e8).toLocaleString('ko-KR') + '억원'
}
function display(metric) {
  const value = metric && metric.status !== 'missing-data' ? number(metric.value) : null
  if (value === null || !['success', 'stale'].includes(metric?.status)) return null
  return metric.unit === 'percent' ? value.toFixed(1) + '%' : metric.unit === 'multiple' ? value.toFixed(2) + '배' : compactWon(value)
}

export function buildKrAnalysis(fundamentals, symbol) {
  const metrics = Object.fromEntries(fundamentals.metrics.map(metric => [metric.id, metric]))
  const row = (label, id, note) => {
    const metric = metrics[id]
    const shown = display(metric)
    return { label, value: shown ?? '산출 불가', ...(shown ? (note ? { note } : {}) : { note: reasonFor(metric) ?? undefined }) }
  }
  const available = ids => ids.every(id => display(metrics[id]) !== null)
  const some = ids => ids.some(id => display(metrics[id]) !== null)
  const status = ids => available(ids) ? 'available' : some(ids) ? 'partial' : 'unavailable'
  const firstReason = ids => ids.map(id => reasonFor(metrics[id])).find(Boolean) ?? '데이터 부족'
  const question = (id, title, ids, summary, extra = []) => ({
    id, title, status: ids.length ? status(ids) : 'unavailable',
    summary: ids.length && some(ids) ? summary : '산출에 필요한 공시 데이터가 확보되지 않았습니다.',
    metrics: [...ids.map(metricId => row(metrics[metricId] ? ({ per: 'PER', pbr: 'PBR', roe: 'ROE', fcf: '잉여현금흐름(FCF)', debtRatio: '부채비율',
      revenueGrowth: '매출 성장률', operatingMargin: '영업이익률', fcfMargin: 'FCF 마진' })[metricId] : metricId, metricId)), ...extra],
    ...(ids.length && !available(ids) ? { reason: firstReason(ids) } : {}),
  })
  const unsupported = reason => ({ status: 'unavailable', metrics: [], reason })
  const observed = id => ['success', 'stale'].includes(metrics[id]?.status) ? number(metrics[id].value) : null
  const trend = (fundamentals.trend ?? []).map(({ year, metrics: list }) => {
    const byId = Object.fromEntries(list.map(metric => [metric.id, metric]))
    const at = id => byId[id] && ['success', 'stale'].includes(byId[id].status) ? number(byId[id].value) : null
    return { year, revenue: at('revenue'), operatingIncome: at('operatingIncome'), netIncome: at('netIncome'), freeCashFlow: at('fcf') }
  }).filter(point => [point.revenue, point.operatingIncome, point.netIncome, point.freeCashFlow].some(value => value !== null))
  return {
    symbol, market: 'KR', currency: 'KRW', asOf: fundamentals.evaluationDate, collectedAt: fundamentals.calculatedAt,
    sources: [{ name: 'OPEN DART', url: 'https://opendart.fss.or.kr/' }, { name: 'KRX OPEN API', url: 'https://openapi.krx.co.kr/' }],
    questions: [
      { id: 1, title: '무엇으로 돈을 버는가?', summary: '사업부문별 매출 구성은 공시 주석 원문이 필요해 아직 수집하지 않습니다.',
        ...unsupported('사업부문·제품별 매출 데이터 미수집') },
      question(2, '성장은 어디서 오는가?', ['revenueGrowth'], '전년 대비 매출 성장률입니다.'),
      question(3, '투자한 돈이 성과를 내는가?', ['roe', 'operatingMargin'], '자기자본 대비 수익성과 영업이익률입니다.',
        [{ label: 'ROIC', value: '산출 불가', note: '영업투하자본·세율 검증 기준 미확정' }]),
      question(4, '이익이 현금으로 들어오는가?', ['fcf', 'fcfMargin'], '영업현금흐름에서 설비투자를 뺀 잉여현금흐름입니다.'),
      question(5, '성장을 감당할 자금이 있는가?', ['debtRatio'], '총부채 ÷ 총자본입니다.'),
      { id: 6, title: '성과가 주주에게 돌아오는가?', summary: '배당·자사주 취득/소각 내역은 아직 수집하지 않습니다.', ...unsupported('배당·자사주 공시 데이터 미수집') },
      question(7, '현재 주가는 저평가인가, 적정 가치 범위는?', ['per', 'pbr'], '기준일 시가총액 대비 이익·자본입니다. 적정 가치 범위는 근거 모델이 없어 제공하지 않습니다.'),
      { id: 8, title: '포지션 청산·수급 충격 위험은?', summary: '투자자별 포지션·신용잔고·공매도 데이터가 필요합니다.', ...unsupported('공개 분석 API에는 수급·신용·공매도 데이터가 없습니다(토스 데이터는 소유자 전용). 소유자 로그인 시 아래 진단 패널에 표시됩니다') },
    ],
    annual: trend,
    ...(fundamentals.interim && { interim: fundamentals.interim }),
    valuation: { per: observed('per'), pbr: observed('pbr'), psr: null, fairLow: null, fairHigh: null, price: null,
      basis: '근거 모델이 없어 적정 가치 범위를 제공하지 않습니다 (PER·PBR은 관측값).' },
  }
}

export function createAnalysisProvider({ fundamentals, sec }) {
  return async (market, symbol) => {
    if (market === 'kr') return fundamentals ? buildKrAnalysis(await fundamentals(symbol), symbol) : unavailable()
    if (!sec) throw new ProviderError(503, 'SEC_NOT_CONFIGURED')
    const analysis = buildUsAnalysis(await sec.companyFacts(symbol), symbol)
    if (!analysis) throw new ProviderError(404, 'SEC_FINANCIALS_NOT_FOUND')
    return analysis
  }
}
