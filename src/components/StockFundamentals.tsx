import { useEffect, useState } from 'react'
import { compactFundamentalValue, fundamentalDefinitions, fundamentalReason, formatFundamentalValue, fundamentalsErrorMessage,
  getStockFundamentals, type FundamentalAccess, type FundamentalMetric, type Fundamentals } from '../services/fundamentals'
import { memberDataEpoch } from '../services/memberTransport'
import { DataSourceInfo } from './InfoTip'

const kstFull = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const kst = (iso: string) => Number.isFinite(Date.parse(iso)) ? kstFull.format(new Date(iso)) + ' KST' : iso

/** Formula, inputs, dates, sources and the exact figure of one metric, inside the shared ⓘ. */
export function MetricBasis({ metric }: { metric: FundamentalMetric }) {
  const definition = fundamentalDefinitions[metric.id]
  const reason = fundamentalReason(metric)
  return <section className="fundamental-basis">
    <h4>{definition.label}</h4>
    <small>{definition.calculation}</small>
    {metric.value !== null && ['success', 'stale'].includes(metric.status) && <small>원본 수치 {formatFundamentalValue(metric)}</small>}
    {reason && <small>{reason}</small>}
    <small>{metric.fiscalEnd ? <>결산일 <time dateTime={metric.fiscalEnd}>{metric.fiscalEnd}</time> · 연간</> : '결산 기준일 미확인'}
      {' · '}{metric.scope === 'CFS' ? '연결' : metric.scope === 'OFS' ? '별도' : '연결·별도 미확인'}</small>
    {['per', 'pbr', 'roe'].includes(metric.id) && <small>{metric.basis === 'consolidated-parent-attributable'
      ? '지배주주 귀속 순이익·자본 기준' : metric.basis === 'separate-entity-net-income-and-equity' ? '별도 기업 순이익·자본 기준' : '귀속 기준 미확인'}</small>}
    {metric.marketDate && <small>시가총액 기준일 <time dateTime={metric.marketDate}>{metric.marketDate}</time></small>}
    <small>출처 {metric.sources.financial ? <a href={metric.sources.financial.url}>{metric.sources.financial.name}</a> : '재무 출처 미확인'}
      {metric.sources.market.length > 0 && <> <span aria-hidden="true">·</span> {metric.sources.market.join(' · ')}</>}</small>
    {metric.receipt && <small><a href={'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=' + metric.receipt.id}>근거 공시</a>
      {' · '}공표일 <time dateTime={metric.receipt.filedAt}>{metric.receipt.filedAt}</time></small>}
    <small>재무 수집 {metric.sources.financialCollectedAt ? <time dateTime={metric.sources.financialCollectedAt}>{kst(metric.sources.financialCollectedAt)}</time> : '미확인'}</small>
  </section>
}

export function FundamentalMetrics({ data }: { data: Fundamentals }) {
  // A reason shared by several metrics (e.g. the whole DART mapping is unverified) is shown once on top, not under every tile.
  const reasons = new Map<string, number>()
  for (const metric of data.metrics) { const reason = fundamentalReason(metric); if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1) }
  const common = [...reasons].filter(([, count]) => count > 1 && count >= Math.ceil(data.metrics.length / 2)).map(([reason]) => reason)
  return <>
    <p className="heatmap-meta">연간 결산 기준 · TTM·분기 지표 미제공 · 평가 기준일 <time dateTime={data.evaluationDate}>{data.evaluationDate}</time>
      <DataSourceInfo label="재무비율 산출 기준">{data.metrics.map(metric => <MetricBasis key={metric.id} metric={metric} />)}</DataSourceInfo></p>
    {common.length > 0 && <div className="notice" role="note"><strong>공통 확인 필요</strong><ul>{common.map(reason => <li key={reason}>{reason}</li>)}</ul></div>}
    <dl className="fundamental-metrics compact">{data.metrics.map(metric => {
      const definition = fundamentalDefinitions[metric.id]
      const reason = fundamentalReason(metric)
      const own = reason && !common.includes(reason) ? reason : null
      return <div key={metric.id} className="fundamental-tile" data-empty={metric.value === null}>
        <dt>{definition.label}</dt>
        <dd>
          <strong title={metric.value === null ? undefined : formatFundamentalValue(metric)}>{compactFundamentalValue(metric)}</strong>
          {metric.status === 'stale' && metric.value !== null && <span className="detail-attention">갱신 지연 · 이전 자료</span>}
          {own && <small>{own}</small>}
        </dd>
      </div>
    })}</dl>
    <p className="heatmap-meta">계산 시각 <time dateTime={data.calculatedAt}>{kst(data.calculatedAt)}</time> · 계산 기준 {data.version}</p>
  </>
}

export function StockFundamentals({ symbol, market, access, revision = 0 }: {
  symbol: string; market: 'KR' | 'US'; access: FundamentalAccess; revision?: number
}) {
  const [shown, setShown] = useState(false)
  const [retry, setRetry] = useState(0)
  const epoch = memberDataEpoch()
  const identity = JSON.stringify([symbol, market, access, epoch, revision, retry])
  const [result, setResult] = useState<{ identity: string; data?: Fundamentals; error?: string }>()
  useEffect(() => {
    if (!shown || market !== 'KR' || access !== 'admin') return
    const controller = new AbortController()
    // Match valuation to the latest confirmed stock session, including weekends/holidays.
    // This uses the same read-only request cache as the price detail.
    void getStockFundamentals(symbol, controller.signal, revision + ':' + retry).then(data => {
      if (!controller.signal.aborted) setResult({ identity, data })
    }, error => {
      if (!controller.signal.aborted) setResult({ identity, error: fundamentalsErrorMessage(error) })
    })
    return () => controller.abort()
  }, [shown, identity, symbol, market, access, revision, retry])
  const current = result?.identity === identity ? result : undefined
  // Ratios are served to the owner account only (server-checked); other accounts get no section at all.
  if (access !== 'admin') return null
  return <section className="panel stock-fundamentals" aria-label="기업 재무비율">
    <h2>기업 재무비율</h2>
    <p className="heatmap-meta">연간 재무자료와 기준일 시세로 계산합니다. 일부 종목에 한해 제공합니다.</p>
    {market !== 'KR' ? <p role="status">미국 종목의 재무비율 데이터는 연결되어 있지 않습니다.</p>
      : <details onToggle={event => setShown(event.currentTarget.open)}>
          <summary>PER·PBR·ROE 및 현금흐름 지표 보기</summary>
          {shown && (!current ? <p role="status">재무비율을 불러오는 중입니다.</p>
            : current.data ? <FundamentalMetrics data={current.data} />
              : <div role="status"><p>{current.error}</p><button type="button" className="button" onClick={() => setRetry(value => value + 1)}>재무비율 다시 조회</button></div>)}
        </details>}
  </section>
}
