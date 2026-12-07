import { useState } from 'react'
import { isNumber, isRecord } from '../services/apiFinanceService'
import { createRequestCache } from '../services/requestCache'
import { usePublicData } from '../services/usePublicData'
import { codeReason, compactMoney } from '../services/insights'
import { marketListings } from '../services/marketListings'
import { financialPercent } from '../services/financialNumbers'
import { LoadingSkeleton } from './LoadingSkeleton'
import { UsFilingsPanel, Unconnected } from './StockInsights'

type Flow = { foreign: number; institution: number; individual: number }
type KrSectors = { source: string; tradingDate: string; collectedAt: string; flows: Record<'KOSPI' | 'KOSDAQ', Flow>
  sectors: { name: string; market: 'KOSPI' | 'KOSDAQ'; changePercent: number; turnover: number }[] }
const cache = createRequestCache<KrSectors>(2, 60_000)
const flowOk = (value: unknown) => isRecord(value) && [value.foreign, value.institution, value.individual].every(isNumber)
function parse(value: unknown): KrSectors {
  if (!isRecord(value) || typeof value.source !== 'string' || !isRecord(value.flows) || !flowOk(value.flows.KOSPI) || !flowOk(value.flows.KOSDAQ)
    || !Array.isArray(value.sectors) || !value.sectors.every(row => isRecord(row) && typeof row.name === 'string' && isNumber(row.changePercent) && isNumber(row.turnover))) throw new Error('Invalid KR sectors')
  return value as unknown as KrSectors
}

export function KrSectorsFlows() {
  const result = usePublicData('/api/v1/market/kr/sectors', 0, parse, 15_000, false, cache)
  return <section className="panel" aria-label="업종별 등락과 시장 수급">
    <div className="panel-heading"><h2>업종별 등락 · 시장 수급</h2></div>
    {!result ? <LoadingSkeleton message="업종·수급 데이터를 불러오는 중입니다." shape="rows" />
      : !result.data ? <Unconnected what="국내 업종별 등락·투자자별 수급" reason={codeReason(result.errorCode, "공식 업종 분류·투자자별 매매동향 공급원 연동 전")} />
        : <>
          <table className="data-table"><caption className="sr-only">시장별 투자자 순매수</caption>
            <thead><tr><th scope="col">시장</th><th scope="col">외국인</th><th scope="col">기관</th><th scope="col">개인</th></tr></thead>
            <tbody>{(['KOSPI', 'KOSDAQ'] as const).map(market => <tr key={market}><th scope="row">{market}</th>
              {(['foreign', 'institution', 'individual'] as const).map(key => { const value = result.data!.flows[market][key]
                return <td key={key} className={value >= 0 ? 'rise' : 'fall'}>{value >= 0 ? '순매수 ' : '순매도 '}{compactMoney(Math.abs(value), 'KRW')}</td> })}</tr>)}</tbody></table>
          <ul className="sector-bars">{[...result.data.sectors].sort((a, b) => b.changePercent - a.changePercent).map(sector => <li key={sector.market + sector.name}>
            <span>{sector.name} <small>{sector.market} · 거래대금 {compactMoney(sector.turnover, 'KRW')}</small></span>
            <span className="bar"><i style={{ width: Math.min(100, Math.abs(sector.changePercent) * 25) + '%' }} className={sector.changePercent >= 0 ? 'rise-bg' : 'fall-bg'} /></span>
            <b className={sector.changePercent >= 0 ? 'rise' : 'fall'}>{financialPercent(sector.changePercent, true)}</b></li>)}</ul>
          <p className="heatmap-meta">기준일 {result.data.tradingDate} · 출처 {result.data.source}</p>
        </>}
  </section>
}

export function UsDisclosures() {
  const symbols = marketListings.filter(entry => entry.listing.market === 'US' && entry.listing.exchange !== 'ARCX')
  const [symbol, setSymbol] = useState(symbols[0].listing.symbol)
  return <section className="panel" aria-label="미국 기업 공시">
    <div className="panel-heading"><h2>미국 기업 공시 (SEC EDGAR)</h2></div>
    <label>종목 <select value={symbol} onChange={event => setSymbol(event.target.value)}>
      {symbols.map(entry => <option key={entry.listing.symbol} value={entry.listing.symbol}>{entry.name} ({entry.listing.symbol})</option>)}</select></label>
    <UsFilingsPanel key={symbol} symbol={symbol} />
  </section>
}
