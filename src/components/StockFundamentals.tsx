import { useEffect, useState } from 'react'
import { fundamentalDefinitions, fundamentalReason, formatFundamentalValue, fundamentalsErrorMessage,
  getStockFundamentals, type FundamentalAccess, type Fundamentals } from '../services/fundamentals'
import { memberDataEpoch } from '../services/memberTransport'

export function FundamentalMetrics({ data }: { data: Fundamentals }) {
  return <>
    <p className="heatmap-meta">연간 결산 기준 · TTM·분기 지표 미제공 · 평가 기준일 <time dateTime={data.evaluationDate}>{data.evaluationDate}</time></p>
    <dl className="fundamental-metrics">{data.metrics.map(metric => {
      const definition = fundamentalDefinitions[metric.id]
      const reason = fundamentalReason(metric)
      return <div key={metric.id}>
        <dt>{definition.label}</dt>
        <dd>
          <strong title={metric.value ?? undefined}>{formatFundamentalValue(metric)}</strong>
          {metric.status === 'stale' && metric.value !== null && <span className="detail-attention">갱신 지연 · 이전 자료</span>}
          {reason && <small>{reason}</small>}
          <small>{metric.fiscalEnd ? <>결산일 <time dateTime={metric.fiscalEnd}>{metric.fiscalEnd}</time> · 연간</> : '결산 기준일 미확인'}
            {' · '}{metric.scope === 'CFS' ? '연결' : metric.scope === 'OFS' ? '별도' : '연결·별도 미확인'}</small>
          <small>{definition.calculation}</small>
          {['per', 'pbr', 'roe'].includes(metric.id) && <small>{metric.basis === 'consolidated-parent-attributable'
            ? '지배주주 귀속 순이익·자본 기준' : metric.basis === 'separate-entity-net-income-and-equity' ? '별도 기업 순이익·자본 기준' : '귀속 기준 미확인'}</small>}
          {metric.marketDate && <small>시가총액 기준일 <time dateTime={metric.marketDate}>{metric.marketDate}</time></small>}
          <small>출처 {metric.sources.financial ? <a href={metric.sources.financial.url}>{metric.sources.financial.name}</a> : '재무 출처 미확인'}
            {metric.sources.market.length > 0 && ' · ' + metric.sources.market.join(', ')}</small>
          {metric.receipt && <small><a href={'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=' + metric.receipt.id}>근거 공시</a>
            {' · '}공표일 <time dateTime={metric.receipt.filedAt}>{metric.receipt.filedAt}</time></small>}
          <small>재무 수집 {metric.sources.financialCollectedAt ? <time dateTime={metric.sources.financialCollectedAt}>{metric.sources.financialCollectedAt}</time> : '미확인'}</small>
        </dd>
      </div>
    })}</dl>
    <p className="heatmap-meta">계산 시각 <time dateTime={data.calculatedAt}>{data.calculatedAt}</time> · 계산 기준 {data.version}</p>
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
    void getStockFundamentals(symbol, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ identity, data })
    }, error => {
      if (!controller.signal.aborted) setResult({ identity, error: fundamentalsErrorMessage(error) })
    })
    return () => controller.abort()
  }, [shown, identity, symbol, market, access])
  const current = result?.identity === identity ? result : undefined
  return <section className="panel stock-fundamentals" aria-label="기업 재무비율">
    <h2>기업 재무비율</h2>
    <p className="heatmap-meta">연간 재무자료와 기준일 시세로 계산합니다. 현재 관리자·일부 종목에 한해 제공합니다.</p>
    {market !== 'KR' ? <p role="status">미국 종목의 재무비율 데이터는 연결되어 있지 않습니다.</p>
      : access !== 'admin' ? <p role="status">{access === 'guest' ? '로그인이 필요하며, 현재 조회 권한은 관리자에게만 있습니다.' : '현재 재무비율은 관리자에게만 제공됩니다. 일반 승인 회원은 조회할 수 없습니다.'}</p>
        : <details onToggle={event => setShown(event.currentTarget.open)}>
          <summary>PER·PBR·ROE 및 현금흐름 지표 보기</summary>
          {shown && (!current ? <p role="status">재무비율을 불러오는 중입니다.</p>
            : current.data ? <FundamentalMetrics data={current.data} />
              : <div role="status"><p>{current.error}</p><button type="button" className="button" onClick={() => setRetry(value => value + 1)}>재무비율 다시 조회</button></div>)}
        </details>}
  </section>
}
