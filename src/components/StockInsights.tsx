import { lazy, Suspense, type ReactNode } from 'react'
import { createRequestCache } from '../services/requestCache'
import { usePublicData } from '../services/usePublicData'
import { codeReason, compactMoney, compactShares, parseAnalysis, parseFlows, parseUsFilings, type CompanyAnalysis, type InterimResult, type InvestorFlows, type SegmentRevenue, type UsFilings } from '../services/insights'
import { LoadingSkeleton } from './LoadingSkeleton'
import { financialPercent } from '../services/financialNumbers'
import { SegmentTabs } from './SegmentTabs'
import { FlowShockPanel } from './FlowShockPanel'
import { formatKrxCollectionTime } from './KrxAfterHoursStatus'

const InsightCharts = lazy(() => import('./InsightCharts'))
const flowCache = createRequestCache<InvestorFlows>(12, 5 * 60_000)
const analysisCache = createRequestCache<CompanyAnalysis>(12, 10 * 60_000)
/** One cached answer per stock, shared by the key figures on the chart tab and the finance tab. */
export function useCompanyAnalysis(symbol: string | undefined, market: 'KR' | 'US') {
  return usePublicData(symbol ? `/api/v1/financials/${market.toLowerCase()}/${encodeURIComponent(symbol)}/analysis` : undefined, 0, parseAnalysis, 15_000, false, analysisCache)
}
const filingCache = createRequestCache<UsFilings>(12, 5 * 60_000)

// Separates screen implementation from live data connection so a missing provider never hides the layout.
export function Unconnected({ what, reason }: { what: string; reason: string }) {
  return <div className="state insight-unconnected" role="status" data-state="unavailable">
    <p>{what} 데이터를 아직 불러오지 못합니다.</p>
    <small>{reason}</small>
  </div>
}

function Flows({ symbol, market }: { symbol: string; market: 'KR' | 'US' }) {
  const result = usePublicData(market === 'KR' ? `/api/v1/market/kr/stocks/${encodeURIComponent(symbol)}/flows` : undefined, 0, parseFlows, 15_000, false, flowCache)
  if (market === 'US') return <p className="state" role="status">미국 종목은 일별 투자자별 순매수 통계가 공개되지 않습니다. 기관 보유 현황(13F)은 분기 지연 자료라 별도 제공 대상입니다.</p>
  if (!result) return <LoadingSkeleton message="투자자별 수급을 불러오는 중입니다." shape="chart" />
  if (!result.data) return <Unconnected what="외국인·기관·개인 수급" reason={codeReason(result.errorCode, "투자자별 수급 응답을 받지 못했거나 형식이 맞지 않습니다. 토스 연동 설정을 확인하세요 (임의 데이터는 만들지 않습니다).")} />
  const rows = result.data.rows
  if (!rows.length) return <p className="state" role="status">표시할 투자자별 수급 데이터가 아직 없습니다. 수집 후 표시됩니다.</p>
  const sum = (key: 'foreign' | 'institution' | 'individual', days: number) => rows.slice(-days).reduce((total, row) => total + row[key], 0)
  const shares = result.data.unit === 'shares'
  const format = (value: number) => shares ? compactShares(value) : compactMoney(value, 'KRW')
  const provisional = rows.at(-1)?.status === 'provisional'
  const label = { foreign: '외국인', institution: '기관', individual: '개인' } as const
  return <>
    <p className="heatmap-meta">{shares ? '순매수 수량(주)' : '순매수 금액(원)'} · 출처 {result.data.source} · 수집 <time dateTime={result.data.collectedAt}>{formatKrxCollectionTime(result.data.collectedAt)}</time></p>
    <table className="data-table net-flow-table"><caption className="sr-only">투자자별 순매수 합계</caption>
      <thead><tr><th scope="col">구분</th><th scope="col">최근 1일</th><th scope="col">5일</th><th scope="col">20일</th></tr></thead>
      <tbody>{(Object.keys(label) as (keyof typeof label)[]).map(key => <tr key={key}><th scope="row">{label[key]}</th>
        {[1, 5, 20].map(days => { const value = sum(key, days); return <td key={days} className={value > 0 ? 'net-buy' : value < 0 ? 'net-sell' : undefined}>
          {value !== 0 && <><small>{value > 0 ? '순매수' : '순매도'}</small> </>}{format(Math.abs(value))}</td> })}</tr>)}</tbody></table>
    {rows.length < 20 && <p className="heatmap-meta" role="note">확보한 거래일이 {rows.length}일이라 5일·20일 합계는 확보한 범위만 반영합니다.</p>}
    {provisional && <p className="heatmap-meta" role="note">최신 거래일은 장중 잠정치입니다. 개인·기타법인은 확정 전이라 0으로 표시되며 저녁 확정 후 갱신됩니다.</p>}
    <Suspense fallback={<LoadingSkeleton message="차트를 준비하는 중입니다." shape="chart" />}><InsightCharts kind="flows" rows={rows} unit={shares ? 'shares' : 'KRW'} /></Suspense>
  </>
}

const interimLabels: Record<string, string> = { revenue: '매출', operatingIncome: '영업이익', netIncome: '순이익', parentNetIncome: '지배주주 순이익' }
const periodLabels = { q1: '1분기', half: '반기', q3: '3분기' }
const trailingReasons: Record<string, string> = { 'interim-period-unverified': '분기 회계기간 미확인', 'preceding-annual-report-unavailable': '직전 사업보고서 미확보', 'consolidation-scope-differs': '연결·별도 기준 불일치' }
const interimReasons: Record<string, string> = {
  'not-collected': '이 종목의 분기 보고서를 아직 수집하지 않았습니다. 조회하면 순서대로 수집합니다.',
  'no-newer-interim-report': '직전 사업보고서 이후의 분기·반기 보고서가 없습니다.', 'fiscal-year-end-unsupported': '12월 결산이 아닌 법인은 분기 실적을 지원하지 않습니다.',
  'superseded-by-annual': '사업보고서가 공시되어 이전 분기 자료는 사용하지 않습니다.', 'filing-date-unverified': '분기 보고서의 접수일을 확인하지 못했습니다.',
  'filed-after-evaluation-date': '분기 보고서가 평가 기준일 이후에 접수되었습니다.', 'identity-unverified': '저장된 분기 자료의 종목 식별이 현재와 일치하지 않습니다.',
  'no-income-accounts': '분기 보고서에서 손익 계정을 확인하지 못했습니다.', 'no-report': '분기 재무제표가 제공되지 않았습니다.',
}
function InterimTable({ interim, mode }: { interim: InterimResult; mode: 'quarter' | 'ttm' }) {
  const amount = (value: string | null, currency: string) => value === null || (currency !== 'KRW' && currency !== 'USD') ? '산출 불가' : compactMoney(Number(value), currency)
  const columns: [string, (row: InterimResult['metrics'][number]) => string][] = mode === 'ttm'
    ? [['최근 12개월', row => amount(row.trailingTwelveMonths, row.currency)]]
    : [['해당 3개월', row => amount(row.quarter, row.currency)], ['누적', row => amount(row.yearToDate, row.currency)],
      ['전년 동기 대비', row => row.yearOverYearPercent === null ? '산출 불가' : financialPercent(row.yearOverYearPercent, true)]]
  return <section aria-label={mode === 'ttm' ? '최근 12개월 실적' : '최근 분기 실적'}>
    <h4>{interim.year}년 {periodLabels[interim.period]} {mode === 'ttm' ? '기준 최근 12개월' : '실적'} <small>({interim.scope === 'CFS' ? '연결' : '별도'} · {interim.fiscalEnd ?? '기준일 미확인'})</small></h4>
    <table className="data-table interim-table"><thead><tr><th scope="col">항목</th>{columns.map(([name]) => <th key={name} scope="col">{name}</th>)}</tr></thead>
      <tbody>{interim.metrics.map(row => <tr key={row.id}><th scope="row">{interimLabels[row.id] ?? row.id}</th>{columns.map(([name, value]) => <td key={name}>{value(row)}</td>)}</tr>)}</tbody></table>
    <div className="interim-cards">{interim.metrics.map(row => <article key={row.id} className="flow-card"><h5>{interimLabels[row.id] ?? row.id}</h5>
      <dl>{columns.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value(row)}</dd></div>)}</dl></article>)}</div>
    {mode === 'ttm' && interim.trailingReason && <small className="detail-attention">최근 12개월 산출 불가: {trailingReasons[interim.trailingReason] ?? interim.trailingReason}</small>}
  </section>
}
function Multiples({ items, note }: { items: [string, number | null | undefined][]; note: string }) {
  return <><dl className="stock-detail-fields">{items.map(([name, value]) =>
    <div key={name}><dt>{name}</dt><dd>{typeof value === 'number' ? value.toFixed(2) + '배' : '산출 불가'}</dd></div>)}</dl><p className="heatmap-meta">{note}</p></>
}
function Periods({ data }: { data: CompanyAnalysis }) {
  const valuation = data.valuation
  const marketNote = valuation?.marketDate ? `시가총액 기준일 ${valuation.marketDate}` : valuation?.reason ? `밸류에이션 산출 불가: ${valuation.reason}` : '시가총액 검증 전'
  const annual = <>
    {data.annual.length > 0 && <Suspense fallback={<LoadingSkeleton message="차트를 준비하는 중입니다." shape="chart" />}><InsightCharts kind="annual" rows={data.annual} currency={data.currency} /></Suspense>}
    {valuation && <Multiples items={[['PER', valuation.per], ['PBR', valuation.pbr], ['PSR', valuation.psr]]}
      note={`${data.annualYear ? data.annualYear + '년 ' : ''}연간 사업보고서 기준${data.market === 'KR' ? ' · ' + marketNote : ''}`} />}
    {valuation && <p className="heatmap-meta">적정 가치 범위: {valuation.fairLow === null || valuation.fairHigh === null ? '산출 불가'
      : `${valuation.fairLow.toLocaleString()} ~ ${valuation.fairHigh.toLocaleString()} ${data.currency}`} — {valuation.basis}</p>}
  </>
  if (data.market !== 'KR') return annual
  const missing = <p className="state" role="status">{interimReasons[data.interimStatus ?? ''] ?? '분기 재무 자료가 없습니다.'}</p>
  return <SegmentTabs label="재무 기준기간" items={[
    { label: '연간', content: annual },
    { label: '분기', content: data.interim ? <InterimTable interim={data.interim} mode="quarter" /> : missing },
    { label: 'TTM', content: data.interim ? <><InterimTable interim={data.interim} mode="ttm" />
      <Multiples items={[['TTM PER', valuation?.ttmPer], ['TTM PSR', valuation?.ttmPsr]]} note={marketNote} /></> : missing },
  ]} />
}
// Bars are proportional to each segment's share of the listed segments' sum (reconciling items excluded).
export function SegmentBars({ segments }: { segments: SegmentRevenue }) {
  return <figure className="segment-bars" aria-label={segments.basisLabel + ' 매출 비중'}>
    <figcaption>{segments.year}년 {segments.scope === 'consolidated' ? '연결' : '별도'} · {segments.basisLabel} · {segments.shareBase}</figcaption>
    <ul>{segments.rows.map(row => <li key={row.name}>
      <span className="segment-name">{row.name}</span>
      <span className="segment-track" aria-hidden="true"><span style={{ width: Math.max(0, Math.min(100, row.sharePercent ?? 0)) + '%' }} /></span>
      <span className="segment-value">{compactMoney(row.revenue, 'KRW')}{row.sharePercent !== null && <small> {row.sharePercent.toFixed(1)}%</small>}</span>
      <small className="segment-extra">{row.growthPercent !== null ? '전년 대비 ' + financialPercent(row.growthPercent, true) : '전년 비교 없음'}
        {row.operatingMarginPercent !== null && ' · 영업이익률 ' + row.operatingMarginPercent.toFixed(1) + '%'}</small>
    </li>)}</ul>
    {segments.reconciling.length > 0 && <p className="heatmap-meta">조정 항목(합계에 더하지 않음): {segments.reconciling.filter(row => row.revenue !== null)
      .map(row => row.name + ' ' + compactMoney(row.revenue!, 'KRW')).join(' · ') || '금액 없음'}</p>}
    <p className="heatmap-meta">출처 OPEN DART 사업보고서 XBRL · 접수번호 <a href={`https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${segments.receiptId}`} rel="noopener noreferrer">{segments.receiptId}</a>
      {segments.filedAt && <> · 접수일 <time dateTime={segments.filedAt}>{segments.filedAt}</time></>}</p>
  </figure>
}

// `owner`: the Toss-based question 8 diagnosis (and its requests) exists only for the owner; other accounts see items 1–7.
function Analysis({ symbol, market, owner }: { symbol: string; market: 'KR' | 'US'; owner: boolean }) {
  const result = useCompanyAnalysis(symbol, market)
  if (!result) return <LoadingSkeleton message="기업 분석을 불러오는 중입니다." shape="detail" />
  if (!result.data) return <>
    <Unconnected what="기업 재무·투자 분석" reason={codeReason(result.errorCode, market === 'KR' ? '공시 재무 자료가 아직 없습니다' : '미국 재무 자료를 아직 제공하지 않습니다')} />
    {market === 'KR' && owner && <section aria-label="8. 포지션 청산·수급 충격"><h4>8. 포지션 청산·수급 충격 진단</h4><FlowShockPanel symbol={symbol} /></section>}
  </>
  const data = result.data
  return <>
    {data.stale && <p className="state data-message" data-state="stale" role="status">이전에 수집한 자료입니다(수집 <time dateTime={data.collectedAt}>{data.collectedAt}</time>). {codeReason(data.staleReason, 'SEC 요청이 일시 제한되었습니다')}</p>}
    <p className="heatmap-meta">기준일 {data.asOf} · 출처 {data.sources.map((source, index) => <span key={source.url}>{index > 0 && ' · '}<a href={source.url}>{source.name}</a></span>)} · 투자 권유가 아닌 참고 정보입니다.</p>
    <Periods data={data} />
    {data.market === 'KR' && <p className="heatmap-meta">{owner ? '아래 8항목은 연간 사업보고서 기준입니다(8번 제외).' : '아래 항목은 연간 사업보고서 기준입니다.'}</p>}
    <ol className="analysis-questions">{data.questions.filter(question => owner || market !== 'KR' || question.id !== 8).map(question => {
      // Question 8 is answered by the owner-only panel; the public "unavailable" notice would contradict it.
      const diagnosis = market === 'KR' && question.id === 8
      const notes = question.metrics.filter(metric => metric.note)
      return <li key={question.id} data-status={diagnosis ? 'partial' : question.status}>
        <h4>{question.id}. {question.title}</h4>
        <p>{diagnosis ? '토스증권 투자자별 매매 자료로 진단합니다.' : question.summary}</p>
        {question.metrics.length > 0 && <dl className="stock-detail-fields">{question.metrics.map(metric => <div key={metric.label}>
          <dt>{metric.label}</dt><dd>{metric.value}</dd></div>)}</dl>}
        {!diagnosis && (question.reason || notes.length > 0) && <details className="analysis-evidence">
          <summary>{question.reason ? '산출 불가 사유' : '산출 근거'}</summary>
          {question.reason && <p>{question.reason}</p>}
          {notes.length > 0 && <ul>{notes.map(metric => <li key={metric.label}>{metric.label}: {metric.note}</li>)}</ul>}
        </details>}
        {question.id === 1 && data.segments && <SegmentBars segments={data.segments} />}
        {diagnosis && <FlowShockPanel symbol={symbol} />}
      </li>
    })}</ol>
  </>
}

export function UsFilingsPanel({ symbol }: { symbol: string }) {
  const result = usePublicData(`/api/v1/disclosures/us?symbol=${encodeURIComponent(symbol)}`, 0, parseUsFilings, 15_000, false, filingCache)
  if (!result) return <LoadingSkeleton message="SEC 공시를 불러오는 중입니다." shape="rows" />
  if (!result.data) return <Unconnected what="미국 기업 공시 (SEC EDGAR)" reason={codeReason(result.errorCode, "SEC 공시를 아직 제공하지 않습니다")} />
  return <>
    {result.data.stale && <p className="state data-message" data-state="stale" role="status">이전에 수집한 공시 목록입니다(수집 <time dateTime={result.data.collectedAt}>{result.data.collectedAt}</time>). {codeReason(result.data.staleReason, 'SEC 요청이 일시 제한되었습니다')}</p>}
    <p className="heatmap-meta">출처 {result.data.source}{result.data.nextEarnings && <> · 다음 실적 발표 예정 <time dateTime={result.data.nextEarnings}>{result.data.nextEarnings}</time></>}</p>
    <ul className="disclosure-list">{result.data.filings.map(filing => <li key={filing.id}>
      <strong>{filing.form}</strong> <a href={filing.url} rel="noopener noreferrer">{filing.title}</a> · <time dateTime={filing.filedAt}>{filing.filedAt}</time></li>)}</ul>
  </>
}

// `evidence` is the formula/receipt-level fundamentals panel (PR #41); it is nested here so the page shows one finance section.
export function StockInsights({ symbol, market, evidence, owner = false }: { symbol: string; market: 'KR' | 'US'; evidence?: ReactNode; owner?: boolean }) {
  return <section className="technical-detail-group stock-insights" aria-label="수급·재무·공시">
    <h3>수급 · 기업 분석 · 공시</h3>
    <SegmentTabs label="종목 심화 정보" items={[
      // KR investor flows come from Toss (owner only); the tab is not shown to other accounts.
      ...(market === 'US' || owner ? [{ label: '투자자별 수급', content: <Flows symbol={symbol} market={market} /> }] : []),
      { label: market === 'KR' && !owner ? '기업 분석' : '기업 분석 8항목', content: <><Analysis symbol={symbol} market={market} owner={owner} />{evidence}</> },
      ...(market === 'US' ? [{ label: '미국 공시(SEC)', content: <UsFilingsPanel symbol={symbol} /> }] : []),
    ]} />
  </section>
}
