import { createRequestCache } from '../services/requestCache'
import { usePublicData } from '../services/usePublicData'
import { codeReason, compactShares } from '../services/insights'
import { confirmedDailyBars } from '../services/tossHistory'
import { diagnoseFlowShock, shockStateLabels, type ShockInput } from '../services/flowShock'
import { LoadingSkeleton } from './LoadingSkeleton'

// Owner-only Toss data. Each endpoint returns { rows } of already normalized records (see vps-api/toss-provider.mjs).
type Rows<T> = { source: string; collectedAt: string; rows: T[] }
const rowsOf = <T,>(value: unknown): Rows<T> => {
  const record = value as { rows?: unknown; source?: unknown; collectedAt?: unknown } | null
  if (!record || !Array.isArray(record.rows) || typeof record.source !== 'string' || typeof record.collectedAt !== 'string') throw new Error('Invalid Toss rows')
  return record as Rows<T>
}
type CandleResponse = { bars: { time: string; tradingDate?: string; close: number; volume: number | null }[]; adjusted: boolean; source: string }
const parseCandles = (value: unknown): CandleResponse => {
  const record = value as CandleResponse | null
  if (!record || !Array.isArray(record.bars)) throw new Error('Invalid candles')
  return record
}
type FlowRecord = { tradingDate: string; foreign: number | null; institution: number | null; status: 'provisional' | 'confirmed' }
type ShortRecord = { tradingDate: string; volumeRate: number | null; volume: number | null; amount: number | null }
type LendRecord = { tradingDate: string; balanceQuantity: number | null; executionQuantity: number | null; repaymentQuantity: number | null }
type CreditRecord = { tradingDate: string; marginLoan: { balanceQuantity: number | null; balanceRate: number | null } | null }

// Daily figures: reopening the tab within five minutes reuses them instead of asking again.
const cacheMs = 5 * 60_000
const flowRows = createRequestCache<Rows<FlowRecord>>(12, cacheMs)
const shortRows = createRequestCache<Rows<ShortRecord>>(12, cacheMs)
const lendRows = createRequestCache<Rows<LendRecord>>(12, cacheMs)
const creditRows = createRequestCache<Rows<CreditRecord>>(12, cacheMs)
const dailyCandles = createRequestCache<CandleResponse>(12, cacheMs)

const stateText = { ok: '해당 없음', triggered: '해당', unknown: '판단 불가' } as const

export function FlowShockPanel({ symbol }: { symbol: string }) {
  const base = `/api/v1/toss/kr/stocks/${encodeURIComponent(symbol)}`
  const flows = usePublicData(`${base}/investor-trading?count=60`, 0, rowsOf<FlowRecord>, 20_000, false, flowRows)
  const shorts = usePublicData(`${base}/short-selling?count=60`, 0, rowsOf<ShortRecord>, 20_000, false, shortRows)
  const lending = usePublicData(`${base}/securities-lending?count=60`, 0, rowsOf<LendRecord>, 20_000, false, lendRows)
  const credit = usePublicData(`${base}/credit-trades?count=60`, 0, rowsOf<CreditRecord>, 20_000, false, creditRows)
  const candles = usePublicData(`/api/v1/toss/candles/${encodeURIComponent(symbol)}?interval=1d&count=120`, 0, parseCandles, 25_000, false, dailyCandles)
  const all = [flows, shorts, lending, credit, candles]
  if (all.some(item => item === undefined)) return <LoadingSkeleton message="공매도·대차·신용·수급 진단을 불러오는 중입니다." shape="chart" />
  const failed = all.find(item => !item?.data)
  if (failed) return <div className="state insight-unconnected" role="status" data-state="unavailable">
    <p>수급 충격 진단에 필요한 토스증권 데이터를 불러오지 못했습니다.</p>
    <small>{codeReason(failed.errorCode, '토스증권 연동 대기 — 서버 설정을 확인하세요. 임의 데이터는 만들지 않습니다.')}</small>
  </div>
  const bars = confirmedDailyBars(candles!.data!.bars).filter(bar => bar.volume !== null).map(bar => ({ date: bar.tradingDate!, close: bar.close, volume: bar.volume as number }))
  const input: ShockInput = {
    bars,
    flows: flows!.data!.rows.filter(row => row.foreign !== null && row.institution !== null).map(row => ({ tradingDate: row.tradingDate, foreign: row.foreign!, institution: row.institution!, status: row.status })),
    shortSelling: shorts!.data!.rows.map(row => ({ tradingDate: row.tradingDate, volumeRate: row.volumeRate })),
    lending: lending!.data!.rows.map(row => ({ tradingDate: row.tradingDate, balanceQuantity: row.balanceQuantity })),
    credit: credit!.data!.rows.map(row => ({ tradingDate: row.tradingDate, balanceQuantity: row.marginLoan?.balanceQuantity ?? null })),
  }
  const result = diagnoseFlowShock(input)
  const latestShort = shorts!.data!.rows.at(-1), latestLend = lending!.data!.rows.at(-1), latestCredit = credit!.data!.rows.at(-1)
  const fmt = (value: number | null | undefined, suffix = '') => value === null || value === undefined ? '—' : `${value.toLocaleString('ko-KR', { maximumFractionDigits: 2 })}${suffix}`
  return <>
    <p className="heatmap-meta">출처 토스증권 Open API · 일봉 {candles!.data!.adjusted ? '수정주가' : '미수정 원본'} · 규칙 기반 진단이며 확률·점수는 제공하지 않습니다.</p>
    <p className="heatmap-meta">가격 기준일 {bars.at(-1)?.date ?? '—'} (확정 일봉) · 수급 기준일 {input.flows.filter(row => row.status !== 'provisional').at(-1)?.tradingDate ?? '—'} (확정치)</p>
    <p className="shock-state" data-state={result.state} role="status"><strong>진단 상태: {shockStateLabels[result.state]}</strong>
      <span> · 평가 {result.evaluated}/{result.signals.length}개 중 해당 {result.triggered}개</span></p>
    {result.state === 'unknown' && <p className="heatmap-meta" role="note">평가 가능한 지표가 부족해 판단하지 않습니다(정상으로 간주하지 않음).</p>}
    <table className="data-table"><caption className="sr-only">수급 충격 진단 근거</caption>
      <thead><tr><th scope="col">신호</th><th scope="col">상태</th><th scope="col">측정값</th><th scope="col">기준</th><th scope="col">기준일</th></tr></thead>
      <tbody>{result.signals.map(signal => <tr key={signal.id} data-signal={signal.state}>
        <th scope="row">{signal.label}<small className="sr-only"> ({signal.basis})</small></th><td>{stateText[signal.state]}</td>
        <td>{signal.value === null ? '—' : signal.unit === '주' ? compactShares(signal.value) : fmt(signal.value, signal.unit)}</td><td>{signal.threshold}</td><td>{signal.asOf ?? '—'}</td></tr>)}</tbody></table>
    <h4>공매도 · 대차 · 신용 (서로 다른 지표)</h4>
    <table className="data-table"><caption className="sr-only">공매도 대차 신용 최신값</caption>
      <thead><tr><th scope="col">구분</th><th scope="col">최신값</th><th scope="col">기준일</th></tr></thead>
      <tbody>
        <tr><th scope="row">공매도 거래 비중(거래, 잔고 아님)</th><td>{fmt(latestShort?.volumeRate, '%')} · 거래량 {latestShort?.volume == null ? '—' : compactShares(latestShort.volume)}</td><td>{latestShort?.tradingDate ?? '—'}</td></tr>
        <tr><th scope="row">대차거래 잔고</th><td>{latestLend?.balanceQuantity == null ? '—' : compactShares(latestLend.balanceQuantity)}</td><td>{latestLend?.tradingDate ?? '—'}</td></tr>
        <tr><th scope="row">신용융자 잔고</th><td>{latestCredit?.marginLoan?.balanceQuantity == null ? '—' : compactShares(latestCredit.marginLoan.balanceQuantity)} · 잔고율 {fmt(latestCredit?.marginLoan?.balanceRate, '%')}</td><td>{latestCredit?.tradingDate ?? '—'}</td></tr>
      </tbody></table>
    <p className="heatmap-meta" role="note">공매도·대차·신용은 거래소 공표 지연이 있어 최신 거래일보다 하루 이상 늦을 수 있습니다. 대차잔고 증가를 공매도 증가로, 신용잔고 증가를 반대매매 발생으로 단정하지 않습니다.</p>
  </>
}
