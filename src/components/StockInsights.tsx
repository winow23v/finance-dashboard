import { lazy, Suspense, type ReactNode } from 'react'
import { createRequestCache } from '../services/requestCache'
import { usePublicData } from '../services/usePublicData'
import { codeReason, compactMoney, compactShares, parseAnalysis, parseFlows, parseUsFilings, type CompanyAnalysis, type InterimResult, type InvestorFlows, type UsFilings } from '../services/insights'
import { LoadingSkeleton } from './LoadingSkeleton'
import { financialPercent } from '../services/financialNumbers'
import { SegmentTabs } from './SegmentTabs'
import { FlowShockPanel } from './FlowShockPanel'

const InsightCharts = lazy(() => import('./InsightCharts'))
const flowCache = createRequestCache<InvestorFlows>(12, 5 * 60_000)
const analysisCache = createRequestCache<CompanyAnalysis>(12, 10 * 60_000)
const filingCache = createRequestCache<UsFilings>(12, 5 * 60_000)

// Separates screen implementation from live data connection so a missing provider never hides the layout.
export function Unconnected({ what, reason }: { what: string; reason: string }) {
  return <div className="state insight-unconnected" role="status" data-state="unavailable">
    <p>{what} 데이터를 아직 불러오지 못합니다.</p>
    <small>화면 구현: 완료 · 실데이터 연동: 대기 — {reason}</small>
  </div>
}

function Flows({ symbol, market }: { symbol: string; market: 'KR' | 'US' }) {
  const result = usePublicData(market === 'KR' ? `/api/v1/market/kr/stocks/${encodeURIComponent(symbol)}/flows` : undefined, 0, parseFlows, 15_000, false, flowCache)
  if (market === 'US') return <p className="state" role="status">미국 종목은 일별 투자자별 순매수 통계가 공개되지 않습니다. 기관 보유 현황(13F)은 분기 지연 자료라 별도 제공 대상입니다.</p>
  if (!result) return <LoadingSkeleton message="투자자별 수급을 불러오는 중입니다." shape="chart" />
  if (!result.data) return <Unconnected what="외국인·기관·개인 수급" reason={codeReason(result.errorCode, "투자자별 수급 응답을 받지 못했거나 형식이 맞지 않습니다. 소유자 계정으로 로그인했고 토스 연동이 켜져 있는지 확인하세요 (임의 데이터는 만들지 않습니다).")} />
  const rows = result.data.rows
  const sum = (key: 'foreign' | 'institution' | 'individual', days: number) => rows.slice(-days).reduce((total, row) => total + row[key], 0)
  const shares = result.data.unit === 'shares'
  const format = (value: number) => shares ? compactShares(value) : compactMoney(value, 'KRW')
  const provisional = rows.at(-1)?.status === 'provisional'
  const label = { foreign: '외국인', institution: '기관', individual: '개인' } as const
  return <>
    <p className="heatmap-meta">{shares ? '순매수 수량(주)' : '순매수 금액(원)'} · 출처 {result.data.source} · 수집 <time dateTime={result.data.collectedAt}>{result.data.collectedAt.slice(0, 16).replace('T', ' ')}</time></p>
    <table className="data-table"><caption className="sr-only">투자자별 순매수 합계</caption>
      <thead><tr><th scope="col">구분</th><th scope="col">최근 1일</th><th scope="col">5일</th><th scope="col">20일</th></tr></thead>
      <tbody>{(Object.keys(label) as (keyof typeof label)[]).map(key => <tr key={key}><th scope="row">{label[key]}</th>
        {[1, 5, 20].map(days => { const value = sum(key, days); return <td key={days} className={value > 0 ? 'net-buy' : value < 0 ? 'net-sell' : undefined}>
          {value > 0 ? '순매수 ' : value < 0 ? '순매도 ' : ''}{format(Math.abs(value))}</td> })}</tr>)}</tbody></table>
    {provisional && <p className="heatmap-meta" role="note">최신 거래일은 장중 잠정치입니다. 개인·기타법인은 확정 전이라 0으로 표시되며 저녁 확정 후 갱신됩니다.</p>}
    <Suspense fallback={<LoadingSkeleton message="차트를 준비하는 중입니다." shape="chart" />}><InsightCharts kind="flows" rows={rows} unit={shares ? 'shares' : 'KRW'} /></Suspense>
  </>
}

const interimLabels: Record<string, string> = { revenue: '매출', operatingIncome: '영업이익', netIncome: '순이익', parentNetIncome: '지배주주 순이익' }
const periodLabels = { q1: '1분기', half: '반기', q3: '3분기' }
const trailingReasons: Record<string, string> = { 'interim-period-unverified': '분기 회계기간 미확인', 'preceding-annual-report-unavailable': '직전 사업보고서 미확보', 'consolidation-scope-differs': '연결·별도 기준 불일치' }
function InterimTable({ interim }: { interim: InterimResult }) {
  const amount = (value: string | null, currency: string) => value === null || (currency !== 'KRW' && currency !== 'USD') ? '산출 불가' : compactMoney(Number(value), currency)
  return <section aria-label="최근 분기 실적">
    <h4>{interim.year}년 {periodLabels[interim.period]} 실적 <small>({interim.scope === 'CFS' ? '연결' : '별도'} · {interim.fiscalEnd ?? '기준일 미확인'})</small></h4>
    <table className="data-table interim-table"><thead><tr><th scope="col">항목</th><th scope="col">해당 3개월</th><th scope="col">누적</th><th scope="col">전년 동기 대비</th><th scope="col">최근 12개월</th></tr></thead>
      <tbody>{interim.metrics.map(row => <tr key={row.id}><th scope="row">{interimLabels[row.id] ?? row.id}</th>
        <td>{amount(row.quarter, row.currency)}</td><td>{amount(row.yearToDate, row.currency)}</td>
        <td>{row.yearOverYearPercent === null ? '산출 불가' : financialPercent(row.yearOverYearPercent, true)}</td>
        <td>{amount(row.trailingTwelveMonths, row.currency)}</td></tr>)}</tbody></table>
    <div className="interim-cards">{interim.metrics.map(row => <article key={row.id} className="flow-card"><h5>{interimLabels[row.id] ?? row.id}</h5>
      <dl><div><dt>해당 3개월</dt><dd>{amount(row.quarter, row.currency)}</dd></div><div><dt>누적</dt><dd>{amount(row.yearToDate, row.currency)}</dd></div>
        <div><dt>전년 동기 대비</dt><dd>{row.yearOverYearPercent === null ? '산출 불가' : financialPercent(row.yearOverYearPercent, true)}</dd></div>
        <div><dt>최근 12개월</dt><dd>{amount(row.trailingTwelveMonths, row.currency)}</dd></div></dl></article>)}</div>
    {interim.trailingReason && <small className="detail-attention">최근 12개월 산출 불가: {trailingReasons[interim.trailingReason] ?? interim.trailingReason}</small>}
  </section>
}
function Analysis({ symbol, market }: { symbol: string; market: 'KR' | 'US' }) {
  const result = usePublicData(`/api/v1/financials/${market.toLowerCase()}/${encodeURIComponent(symbol)}/analysis`, 0, parseAnalysis, 15_000, false, analysisCache)
  if (!result) return <LoadingSkeleton message="기업 분석을 불러오는 중입니다." shape="detail" />
  if (!result.data) return <>
    <Unconnected what="기업 재무·투자 분석" reason={codeReason(result.errorCode, market === 'KR' ? '재무 분석 API 미배포 또는 공시 재무 자료 미수집' : '미국 재무 공급원(SEC XBRL) 미연결')} />
    {market === 'KR' && <section aria-label="8. 포지션 청산·수급 충격"><h4>8. 포지션 청산·수급 충격 진단</h4><FlowShockPanel symbol={symbol} /></section>}
  </>
  const data = result.data
  return <>
    <p className="heatmap-meta">기준일 {data.asOf} · 출처 {data.sources.map(source => <a key={source.url} href={source.url}>{source.name}</a>)} · 투자 권유가 아닌 참고 정보입니다.</p>
    {data.annual.length > 0 && <Suspense fallback={<LoadingSkeleton message="차트를 준비하는 중입니다." shape="chart" />}><InsightCharts kind="annual" rows={data.annual} currency={data.currency} /></Suspense>}
    {data.interim && <InterimTable interim={data.interim} />}
    {data.valuation && <dl className="stock-detail-fields">
      {([['PER', data.valuation.per], ['PBR', data.valuation.pbr], ['PSR', data.valuation.psr]] as const).map(([name, value]) =>
        <div key={name}><dt>{name}</dt><dd>{value === null ? '산출 불가' : value.toFixed(2) + '배'}</dd></div>)}
      <div><dt>적정 가치 범위</dt><dd>{data.valuation.fairLow === null || data.valuation.fairHigh === null ? '산출 불가'
        : `${data.valuation.fairLow.toLocaleString()} ~ ${data.valuation.fairHigh.toLocaleString()} ${data.currency}`}<small>{data.valuation.basis}</small></dd></div>
    </dl>}
    <ol className="analysis-questions">{data.questions.map(question => <li key={question.id} data-status={question.status}>
      <h4>{question.id}. {question.title}</h4>
      <p>{question.summary}</p>
      {question.metrics.length > 0 && <dl className="stock-detail-fields">{question.metrics.map(metric => <div key={metric.label}>
        <dt>{metric.label}</dt><dd>{metric.value}{metric.note && <small>{metric.note}</small>}</dd></div>)}</dl>}
      {question.reason && <small className="detail-attention">산출 불가 사유: {question.reason}</small>}
      {market === 'KR' && question.id === 8 && <FlowShockPanel symbol={symbol} />}
    </li>)}</ol>
  </>
}

export function UsFilingsPanel({ symbol }: { symbol: string }) {
  const result = usePublicData(`/api/v1/disclosures/us?symbol=${encodeURIComponent(symbol)}`, 0, parseUsFilings, 15_000, false, filingCache)
  if (!result) return <LoadingSkeleton message="SEC 공시를 불러오는 중입니다." shape="rows" />
  if (!result.data) return <Unconnected what="미국 기업 공시 (SEC EDGAR)" reason={codeReason(result.errorCode, "SEC 공시 API 미배포")} />
  return <>
    <p className="heatmap-meta">출처 {result.data.source}{result.data.nextEarnings && <> · 다음 실적 발표 예정 <time dateTime={result.data.nextEarnings}>{result.data.nextEarnings}</time></>}</p>
    <ul className="disclosure-list">{result.data.filings.map(filing => <li key={filing.id}>
      <strong>{filing.form}</strong> <a href={filing.url} rel="noopener noreferrer">{filing.title}</a> · <time dateTime={filing.filedAt}>{filing.filedAt}</time></li>)}</ul>
  </>
}

// `evidence` is the formula/receipt-level fundamentals panel (PR #41); it is nested here so the page shows one finance section.
export function StockInsights({ symbol, market, evidence }: { symbol: string; market: 'KR' | 'US'; evidence?: ReactNode }) {
  return <section className="technical-detail-group stock-insights" aria-label="수급·재무·공시">
    <h3>수급 · 기업 분석 · 공시</h3>
    <SegmentTabs label="종목 심화 정보" items={[
      { label: '투자자별 수급', content: <Flows symbol={symbol} market={market} /> },
      { label: '기업 분석 8항목', content: <><Analysis symbol={symbol} market={market} />{evidence}</> },
      ...(market === 'US' ? [{ label: '미국 공시(SEC)', content: <UsFilingsPanel symbol={symbol} /> }] : []),
    ]} />
  </section>
}
