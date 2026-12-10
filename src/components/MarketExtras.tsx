import { useState } from 'react'
import { isNumber, isRecord } from '../services/apiFinanceService'
import { createRequestCache } from '../services/requestCache'
import { usePublicData } from '../services/usePublicData'
import { codeReason, compactMoney } from '../services/insights'
import { marketListings } from '../services/marketListings'
import { SectorBars } from './SectorBars'
import { LoadingSkeleton } from './LoadingSkeleton'
import { UsFilingsPanel, Unconnected } from './StockInsights'

// Net buy amounts (KRW). null = provider did not supply the value (shown as "미제공", never as 0).
type Flow = { foreign: number | null; institution: number | null; individual: number | null
  tradingDate?: string | null; updatedAt?: string | null; provisional?: boolean | null }
type KrSectors = { source: string; tradingDate: string | null; collectedAt: string; sectorBasis?: string; flows: Record<'KOSPI' | 'KOSDAQ', Flow>
  sectors: { name: string; market: string; changePercent: number; turnover: number | null }[] }
const cache = createRequestCache<KrSectors>(2, 60_000)
const amount = (value: unknown) => value === null || isNumber(value)
const flowOk = (value: unknown) => isRecord(value) && [value.foreign, value.institution, value.individual].every(amount)
function parse(value: unknown): KrSectors {
  if (!isRecord(value) || typeof value.source !== 'string' || !isRecord(value.flows) || !flowOk(value.flows.KOSPI) || !flowOk(value.flows.KOSDAQ)
    || !(value.tradingDate === null || typeof value.tradingDate === 'string')
    || !Array.isArray(value.sectors) || !value.sectors.every(row => isRecord(row) && typeof row.name === 'string' && isNumber(row.changePercent) && amount(row.turnover))) throw new Error('Invalid KR sectors')
  return value as unknown as KrSectors
}
const investors = { foreign: '외국인', institution: '기관', individual: '개인' } as const
function NetAmount({ value }: { value: number | null }) {
  if (value === null) return <span className="krx-flat">미제공</span>
  return <span className={value >= 0 ? 'net-buy' : 'net-sell'}>{value >= 0 ? '순매수 ' : '순매도 '}{compactMoney(Math.abs(value), 'KRW')}</span>
}
const kstTime = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
function flowNote(data: KrSectors) {
  const flows = [data.flows.KOSPI, data.flows.KOSDAQ]
  const updated = flows.map(flow => flow.updatedAt).filter((value): value is string => !!value && Number.isFinite(Date.parse(value))).sort().at(-1)
  return [flows.some(flow => flow.provisional) ? '당일 잠정치(장 종료 전까지 변동)' : null,
    updated ? '공급자 갱신 ' + kstTime.format(new Date(updated)) + ' KST' : null].filter(Boolean).join(' · ')
}

// Shown only where the data can exist (owner account); other members never get an empty "미연결" card.
export function KrSectorsFlows({ summary }: { summary?: boolean } = {}) {
  const result = usePublicData('/api/v1/market/kr/sectors', 0, parse, 15_000, false, cache)
  if (result && !result.data && summary) return null
  return <section className="panel" aria-label="업종별 등락과 시장 수급">
    <div className="panel-heading"><h2>시장 수급 · 업종 강약 <small>토스증권 · 소유자 전용</small></h2></div>
    {!result ? <LoadingSkeleton message="업종·수급 데이터를 불러오는 중입니다." shape="rows" />
      : !result.data ? <Unconnected what="국내 업종별 등락·투자자별 수급" reason={codeReason(result.errorCode, "공식 업종 분류·투자자별 매매동향 공급원 연동 전")} />
        : <>
          <h3 className="sub-heading">투자자별 순매수 (시장 전체 거래대금)</h3>
          <table className="data-table flow-table"><caption className="sr-only">시장별 투자자 순매수</caption>
            <thead><tr><th scope="col">시장</th><th scope="col">외국인</th><th scope="col">기관</th><th scope="col">개인</th></tr></thead>
            <tbody>{(['KOSPI', 'KOSDAQ'] as const).map(market => <tr key={market}><th scope="row">{market}</th>
              {(['foreign', 'institution', 'individual'] as const).map(key => <td key={key}><NetAmount value={result.data!.flows[market][key]} /></td>)}</tr>)}</tbody></table>
          <div className="flow-cards">{(['KOSPI', 'KOSDAQ'] as const).map(market => <article key={market} className="flow-card"><h3>{market}</h3>
            <dl>{(['foreign', 'institution', 'individual'] as const).map(key => <div key={key}><dt>{investors[key]}</dt>
              <dd><NetAmount value={result.data!.flows[market][key]} /></dd></div>)}</dl></article>)}</div>
          {!!flowNote(result.data) && <p className="heatmap-meta">{flowNote(result.data)}</p>}
          {result.data.sectors.length ? <>
            <h3 className="sub-heading">업종 강약 <small>{result.data.sectorBasis === 'toss-top-trading-amount-1d' ? '거래대금 상위 업종 · 토스 자체 분류' : '업종 분류 기준 공급자 표기'}</small></h3>
            <SectorBars domestic label="업종별 등락률" turnoverCurrency="KRW" rows={result.data.sectors.map(sector => ({ id: sector.market + sector.name, name: sector.name,
              note: sector.market === 'TOSS' ? undefined : sector.market, changePercent: sector.changePercent, turnover: sector.turnover ?? undefined }))} />
          </> : <p className="state" role="status">업종 등락 데이터가 없습니다.</p>}
          <p className="heatmap-meta">기준일 {result.data.tradingDate ?? '공급자 미제공'} · 출처 {result.data.source} · 공식 업종지수가 아닙니다.</p>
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
