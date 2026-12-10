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
  'opening-equity-date-mismatch': '기초자본 기준일 불일치',
  'nonpositive-average-assets': '평균 자산이 0 이하라 계산 불가',
  'financial-snapshot-expired': '새 공시 확인 전 자료',
  'market-observation-unavailable': 'KRX 시세 자료 없음',
  'issuer-share-evidence-unavailable': '발행주식 총수 공시 미수집(보통주 기준)',
  'issuer-share-count-mismatch': 'KRX 상장주식수와 DART 발행주식 총수 불일치',
  'issuer-preferred-link-unverified': '우선주 등 종류주식 연결 미검증',
  'issuer-validation-expired': '발행사 검증 유효기간 만료',
  'issuer-evidence-incomplete': '발행사 등록 근거 불완전',
  'issuer-claim-conflict': '발행사 등록 정보 충돌',
  'issuer-not-registered': '발행사 범위 미검증',
  'listed-shares-changed-or-unverified': '상장주식수 변동 또는 미검증',
  'interim-unavailable': '분기 보고서 없음',
  'interim-period-unverified': '분기 회계기간 미확인',
  'preceding-annual-report-unavailable': '직전 사업보고서 미확보',
  'consolidation-scope-differs': '연결·별도 기준 불일치',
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

function shareholderQuestion(dividends, treasury) {
  const title = '성과가 주주에게 돌아오는가?'
  const metrics = []
  const shown = (value, unit) => value === null || value === undefined ? '—' : Number(value).toLocaleString('ko-KR') + unit
  const latest = dividends?.years[0]
  if (latest) {
    const trend = field => dividends.years.slice().reverse().map(item => item.year + ' ' + shown(item[field], '')).join(' → ')
    metrics.push({ label: '주당 현금배당금(보통주)', value: shown(latest.perShare, '원'), note: trend('perShare') },
      { label: '현금배당금 총액', value: latest.totalMillion === null ? '—' : compactWon(Number(latest.totalMillion) * 1e6), note: latest.year + '년' },
      { label: '배당성향', value: shown(latest.payoutConsolidated ?? latest.payoutSeparate, '%'), note: latest.payoutConsolidated !== null ? '연결' : '별도' },
      { label: '배당수익률(공시)', value: shown(latest.yieldPercent, '%'), note: '사업보고서 기재값' })
  }
  if (treasury) metrics.push({ label: '자기주식 취득', value: shown(treasury.acquired, '주') }, { label: '자기주식 처분', value: shown(treasury.disposed, '주') },
    { label: '자기주식 소각', value: shown(treasury.cancelled, '주') }, { label: '기말 자기주식', value: shown(treasury.held, '주') })
  const source = [dividends, treasury].filter(Boolean)
  return source.length
    ? { id: 6, title, status: dividends && treasury ? 'available' : 'partial', metrics,
      summary: `${source[0].year}년 사업보고서 기준(접수번호 ${source[0].receiptId}, 보통주).` }
    : { id: 6, title, status: 'unavailable', metrics: [], summary: '배당·자기주식 공시를 아직 수집하지 못했습니다.', reason: '배당·자사주 공시 데이터 미수집' }
}

const segmentStatusText = { 'not-provided': '이 기업의 공시 XBRL에 부문별 매출 태그가 없습니다(단일 부문·금융업 등)',
  unreadable: '공시 XBRL 원본을 해석하지 못했습니다' }
const basisText = { 'operating-segments': '영업부문(IFRS 8)', 'revenue-disaggregation': '제품·서비스별 매출 분해(IFRS 15)', other: '부문 구분(기준 미확인)' }

// Question 1 from the annual report's filed XBRL. Shares are of the listed segments' sum before reconciling items,
// never of consolidated revenue; reconciling items are listed apart and never added in.
export function segmentAnalysis(segments) {
  if (!segments || segments.status !== 'available' || !segments.periods?.length) return null
  const [current, prior] = segments.periods
  const rows = current.segments.filter(row => Number.isFinite(row.revenue))
  const total = rows.reduce((sum, row) => sum + Math.max(row.revenue, 0), 0)
  const priorBy = new Map((prior?.basis === current.basis && prior?.scope === current.scope ? prior.segments : []).map(row => [row.member, row]))
  const percent = (value, base) => base > 0 && Number.isFinite(value) ? Math.round(value / base * 1000) / 10 : null
  return {
    basis: current.basis, basisLabel: basisText[current.basis] ?? current.basis, scope: current.scope,
    year: segments.year, fiscalEnd: segments.fiscalEnd, period: { start: current.start, end: current.end },
    receiptId: segments.receipt, filedAt: segments.filedAt, shareBase: '표시 부문 매출 합계 대비 (내부거래·조정 전)',
    rows: rows.map(row => {
      const before = priorBy.get(row.member)
      return { name: row.name, revenue: row.revenue, operatingIncome: row.operatingIncome ?? null,
        sharePercent: percent(Math.max(row.revenue, 0), total),
        operatingMarginPercent: row.operatingIncome != null ? percent(row.operatingIncome, row.revenue) : null,
        growthPercent: before?.revenue > 0 ? Math.round((row.revenue / before.revenue - 1) * 1000) / 10 : null }
    }),
    reconciling: current.reconciling.map(row => ({ name: row.name, revenue: row.revenue ?? null, operatingIncome: row.operatingIncome ?? null })),
  }
}

function segmentQuestion(segments) {
  const title = '무엇으로 돈을 버는가?'
  const data = segmentAnalysis(segments)
  if (!data) {
    const reason = segments ? segmentStatusText[segments.status] ?? '사업부문 매출 미제공' : '사업부문 매출 미수집(다음 공시 수집 때 확보)'
    return { id: 1, title, status: 'unavailable', metrics: [], summary: '사업보고서 XBRL의 부문별 매출이 아직 없습니다.', reason }
  }
  const scope = data.scope === 'consolidated' ? '연결' : '별도'
  return { id: 1, title, status: 'available',
    summary: `${data.year}년 사업보고서 ${scope} 기준 ${data.basisLabel} 매출입니다. 비중은 ${data.shareBase}이며, 조정 항목은 따로 표시합니다(접수번호 ${data.receiptId}).`,
    metrics: [...data.rows.map(row => ({ label: row.name, value: compactWon(row.revenue),
      note: [row.sharePercent !== null && '비중 ' + row.sharePercent.toFixed(1) + '%', row.growthPercent !== null && '전년 대비 ' + (row.growthPercent > 0 ? '+' : '') + row.growthPercent.toFixed(1) + '%',
        row.operatingMarginPercent !== null && '영업이익률 ' + row.operatingMarginPercent.toFixed(1) + '%'].filter(Boolean).join(' · ') || undefined })),
    ...data.reconciling.filter(row => row.revenue !== null).map(row => ({ label: row.name + ' (조정)', value: compactWon(row.revenue), note: '부문 합계에 더하지 않음' }))] }
}

export function buildKrAnalysis(fundamentals, symbol) {
  const metrics = Object.fromEntries(fundamentals.metrics.map(metric => [metric.id, metric]))
  const supplement = fundamentals.supplement ?? {}
  const coverageReason = fundamentals.market?.issuer?.coverageReason
  const extra = (label, item, format) => item?.value != null ? { label, value: format(item.value) }
    : { label, value: '산출 불가', ...(item?.reason && { note: reasonText[item.reason] ?? item.reason }) }
  const percentText = value => value.toFixed(1) + '%'
  const { dividends, treasury } = fundamentals.shareholder ?? {}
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
      segmentQuestion(fundamentals.segments),
      question(2, '성장은 어디서 오는가?', ['revenueGrowth'], '전년 대비 매출 성장률입니다.'),
      question(3, '투자한 돈이 성과를 내는가?', ['roe', 'operatingMargin'], '자기자본 대비 수익성과 영업이익률입니다.',
        [extra('ROA', supplement.roa, percentText), extra('순이익률', supplement.netMargin, percentText),
          { label: 'ROIC', value: '산출 불가', note: '영업투하자본·세율 검증 기준 미확정' }]),
      question(4, '이익이 현금으로 들어오는가?', ['fcf', 'fcfMargin'], '영업현금흐름에서 설비투자를 뺀 잉여현금흐름입니다.',
        [extra('영업현금흐름', supplement.operatingCashFlow, compactWon), extra('설비투자(CAPEX)', supplement.capex, compactWon)]),
      question(5, '성장을 감당할 자금이 있는가?', ['debtRatio'], '총부채 ÷ 총자본입니다.'),
      shareholderQuestion(dividends, treasury),
      question(7, '현재 주가는 저평가인가, 적정 가치 범위는?', ['per', 'pbr'], '기준일 시가총액 대비 연간 이익·자본입니다. 적정 가치 범위는 근거 모델이 없어 제공하지 않습니다.'),
      { id: 8, title: '포지션 청산·수급 충격 위험은?', summary: '투자자별 포지션·신용잔고·공매도 데이터가 필요합니다.', ...unsupported('공개 분석 API에는 수급·신용·공매도 데이터가 없습니다(토스 데이터는 소유자 전용). 소유자 로그인 시 아래 진단 패널에 표시됩니다') },
    ],
    annual: trend,
    ...(segmentAnalysis(fundamentals.segments) && { segments: segmentAnalysis(fundamentals.segments) }),
    ...(fundamentals.interim && { interim: fundamentals.interim }),
    ...(fundamentals.interimStatus && { interimStatus: fundamentals.interimStatus }),
    ...((dividends || treasury) && { shareholder: { dividends, treasury } }),
    annualYear: supplement.fiscalYear ?? null,
    valuation: { per: observed('per'), pbr: observed('pbr'), psr: supplement.psr?.value ?? null,
      ttmPer: supplement.ttmPer?.value ?? null, ttmPsr: supplement.ttmPsr?.value ?? null,
      marketDate: fundamentals.market?.issuer?.status === 'success' ? fundamentals.evaluationDate : null,
      reason: observed('per') === null || observed('pbr') === null
        ? reasonText[coverageReason] ?? reasonFor(metrics.per ?? {}) ?? null : null,
      fairLow: null, fairHigh: null, price: null,
      basis: '근거 모델이 없어 적정 가치 범위를 제공하지 않습니다 (PER·PBR·PSR은 관측값).' },
  }
}

const maximumMarketLagMs = 14 * 86_400_000

export function createAnalysisProvider({ fundamentals, sec, marketDate, clock = Date.now }) {
  // Evaluate on the newest collected KRX trading date so a same-date market cap exists. Fall back to today when that
  // date is unknown, old, or predates the cached filings' identity.
  async function evaluate(symbol) {
    const date = await marketDate?.(symbol).catch(() => null)
    if (date && clock() - Date.parse(date) < maximumMarketLagMs) {
      const result = await fundamentals(symbol, date)
      if (result.mapping?.status === 'exact-code') return result
    }
    return fundamentals(symbol)
  }
  return async (market, symbol) => {
    if (market === 'kr') return fundamentals ? buildKrAnalysis(await evaluate(symbol), symbol) : unavailable()
    if (!sec) throw new ProviderError(503, 'SEC_NOT_CONFIGURED')
    const analysis = buildUsAnalysis(await sec.companyFacts(symbol), symbol)
    if (!analysis) throw new ProviderError(404, 'SEC_FINANCIALS_NOT_FOUND')
    return analysis
  }
}
