import { financialNumber, financialPercent } from '../services/financialNumbers'
import { formatWon } from '../services/formatWon'
import type { KrxAnalysis } from '../types/finance'

// ETF/ETN facts from the KRX ETP daily-trade row of the same trading date. Values KRX does not supply are shown as 미제공,
// never estimated; company financial ratios (PER/PBR/ROE) do not apply to funds and are not shown.
export function EtpProductInfo({ data }: { data: KrxAnalysis }) {
  const details = data.details
  const etf = data.market === 'ETF'
  const close = data.quote?.price ?? null
  const basis = etf ? details?.nav ?? null : details?.indicativeValue ?? null
  const gap = close !== null && basis !== null && basis > 0 ? (close - basis) / basis * 100 : null
  const missing = <span className="muted">미제공</span>
  return <section className="etp-info" aria-label={(etf ? 'ETF' : 'ETN') + ' 상품 정보'}>
    <h3>{etf ? 'ETF' : 'ETN'} 상품 정보 <small>KRX {etf ? 'ETF' : 'ETN'} 일별매매정보 · 기준일 {data.quote?.tradingDate ?? data.latestDate ?? '미확인'}</small></h3>
    <dl className="stock-detail-fields">
      <div><dt>{etf ? '순자산가치 (NAV)' : '지표가치 (IV)'}</dt><dd>{basis === null ? missing : financialNumber(basis, 2) + '원'}</dd></div>
      <div><dt>괴리율</dt><dd>{gap === null ? missing : <>{financialPercent(gap, true)}<small>종가와 {etf ? 'NAV' : 'IV'}로 계산</small></>}</dd></div>
      {etf ? <div><dt>순자산총액</dt><dd>{details?.netAssets == null ? missing : formatWon(details.netAssets)}</dd></div>
        : <div><dt>지표가치총액</dt><dd>{details?.indicativeValueAmount == null ? missing : formatWon(details.indicativeValueAmount)}</dd></div>}
      <div><dt>기초지수</dt><dd>{details?.underlying ? <>{details.underlying.name}
        {details.underlying.value !== null && <small>{financialNumber(details.underlying.value, 2)}
          {details.underlying.changePercent !== null && ' (' + financialPercent(details.underlying.changePercent, true) + ')'}</small>}</> : missing}</dd></div>
      {!etf && <>
        <div><dt>발행사</dt><dd>{missing}<small>KRX ETN 일별매매정보에 없음</small></dd></div>
        <div><dt>만기일</dt><dd>{missing}<small>KRX ETN 일별매매정보에 없음</small></dd></div>
      </>}
    </dl>
    <p className="heatmap-meta">{etf ? 'ETF' : 'ETN'}는 기업 재무제표 분석(PER·PBR·ROE) 대상이 아니어서 표시하지 않습니다.</p>
  </section>
}
