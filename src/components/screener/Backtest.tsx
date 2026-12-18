import { useEffect, useMemo, useRef, useState } from 'react'
import { StockPicker } from '../StockPicker'
import { cachedName, useSymbolNames } from '../../services/symbolNames'
import { backtestConfig, defaultCapital, runStockBacktest, unavailableMessage, type Assumptions, type BacktestOk, type BacktestOutcome, type BacktestTrade, type RunRequest } from '../../services/backtest'
import { strategies, strategyById } from '../../services/discovery'
import { financialNumber, financialPercent } from '../../services/financialNumbers'
import { formatMoney } from '../../services/money'
import { stockHref } from '../../services/marketListings'
import { listingOf } from '../../services/screener'
import { InfoTip } from '../InfoTip'
import { LoadingSkeleton } from '../LoadingSkeleton'
import { PriceChart, type ChartLine } from '../charts/PriceChart'

type Market = 'KR' | 'US'
type Period = keyof typeof backtestConfig.periods
type Ok = Extract<BacktestOutcome, { status: 'ok' }>
/** Trading days of history the strategies need before their first judgement (the discovery rule). */
const warmup = 120
const periodNames: Record<Period, string> = { '3M': '3개월', '6M': '6개월', '1Y': '1년' }
const symbolPattern: Record<Market, RegExp> = { KR: /^[0-9A-Z]{6}$/, US: /^[A-Z][A-Z0-9-]{0,15}$/ }
const exitNames: Record<string, string> = { release: '신호 해제', stop: '손절', take: '익절', 'hold-days': '보유 기간 만료' }
const strategyName = (id: string) => id === 'hold' ? '단순 보유' : strategyById(id)?.name ?? id
const currency = (market: Market) => market === 'KR' ? 'KRW' : 'USD'
const tone = (value: number) => !value ? 'flat' : value > 0 ? 'up' : 'down'
const percent = (value: number | null) => value === null ? '—' : financialPercent(value, true)

type TaxMode = 'auto' | 'manual' | 'none'
type Form = { market: Market; symbol: string; strategy: string; period: Period; capital: string; feeBuy: string; feeSell: string; slipBuy: string; slipSell: string
  taxMode: TaxMode; tax: string; stop: string; take: string; hold: string; entryMode: 'new' | 'met'; exitOnRelease: boolean; split: '' | '20' | '30'; inWon: boolean }
const blank = (market: Market): Pick<Form, 'capital' | 'taxMode'> => ({ capital: String(defaultCapital[market]), taxMode: market === 'KR' ? 'auto' : 'none' })
/** Settings named in the address (a link from the auto-discovery list), removed once read. */
function entryForm(): Partial<Form> {
  const query = new URLSearchParams(location.search)
  const market = query.get('market') === 'US' ? 'US' : query.get('market') === 'KR' ? 'KR' : undefined
  const symbol = query.get('symbol')?.toUpperCase(), strategy = query.get('strategy')
  if (!market || !symbol || !symbolPattern[market].test(symbol)) return {}
  for (const key of ['market', 'symbol', 'strategy']) query.delete(key)
  const rest = query.toString()
  history.replaceState(history.state, '', location.pathname + (rest ? '?' + rest : '') + location.hash)
  return { market, symbol, ...(strategies.some(item => item.id === strategy) && { strategy: strategy! }), ...blank(market) }
}
const initialForm = (): Form => ({ market: 'KR', symbol: '', strategy: 'uptrend', period: '6M', ...blank('KR'), feeBuy: '', feeSell: '', slipBuy: '', slipSell: '', tax: '',
  stop: '', take: '', hold: '', entryMode: 'new', exitOnRelease: true, split: '', inWon: false, ...entryForm() })

/** Empty means "not set"; anything else must be a plain number, or the run is not started. */
const number = (text: string): number | null | undefined => text.trim() === '' ? null : /^\d+(\.\d+)?$/.test(text.trim()) ? Number(text) : undefined

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
}

function Stat({ label, value, tone: toneName, tip, strong }: { label: string; value: string; tone?: string; tip?: string; strong?: boolean }) {
  return <div className="bt-stat" data-strong={strong || undefined}><dt>{label}{tip && <InfoTip label={label}><p>{tip}</p></InfoTip>}</dt><dd className={'num ' + (toneName ?? '')}>{value}</dd></div>
}

const pct = (value: number) => financialNumber(value, 2) + '%'
/** Which costs, taxes and conversions the figures contain, in plain words. */
function costLines(result: BacktestOk, assumptions: Assumptions, won: boolean): { label: string; text: string; applied: boolean }[] {
  const { costs } = result
  const fee = costs.feeBuyPercent || costs.feeSellPercent
  const slip = costs.slipBuyPercent || costs.slipSellPercent
  const tax = assumptions.tax
  return [
    { label: '수수료', applied: fee > 0, text: fee > 0 ? `매수 ${pct(costs.feeBuyPercent)} · 매도 ${pct(costs.feeSellPercent)} (입력값)` : '미반영 (입력하지 않음)' },
    { label: '슬리피지', applied: slip > 0, text: slip > 0 ? `매수 ${pct(costs.slipBuyPercent)} · 매도 ${pct(costs.slipSellPercent)}, 체결가를 불리하게 반영` : '미반영 (입력하지 않음)' },
    { label: '세금', applied: tax.status !== 'none', text: tax.kind === 'schedule'
      ? `매도일별 법정 세율표 적용(${tax.board}: 2025년 ${tax.board === 'KOSPI' ? '증권거래세 0% + 농어촌특별세 0.15%' : '0.15%'}, 2026년 이후 ${tax.board === 'KOSPI' ? '0.05% + 0.15%' : '0.20%'})${costs.tax === 'partial' ? ` · 세율 미확인 기간의 매도 ${costs.unknownTaxSales}건은 세금 미반영` : ''}`
      : tax.kind === 'manual' ? '입력한 세율을 모든 매도에 적용' : tax.kind === 'unknown-board' ? `미반영 (${tax.board ?? '이 상품'}의 세율표를 공식 자료에서 확인하지 못함)`
        : assumptions.currency === 'USD' ? '미반영 (미국 매도 규제 수수료는 반영하지 않음)' : '미반영 (선택하지 않음)' },
    { label: '환율', applied: won, text: assumptions.currency === 'KRW' ? '해당 없음 (원화 종목)' : won ? '일별 참고환율로 원화 환산 (스프레드 없음)' : '미반영 (달러 기준, 환율 적용 안 함)' },
    { label: '배당', applied: assumptions.dividends === 'included-in-prices', text: assumptions.dividends === 'included-in-prices' ? '수정 종가에 이미 포함 (별도로 더하지 않음)' : '미반영 (검증된 배당 자료 없음, 추정하지 않음)' },
    { label: '액면분할', applied: true, text: assumptions.split === 'cut-at-break' ? '분할 미반영 종가: 가격이 ±30% 넘게 끊기면 그 이후 일봉만 사용' : '공급처가 분할을 반영한 수정 종가를 사용' },
  ]
}

function Assume({ result, assumptions, won }: { result: BacktestOk; assumptions: Assumptions; won: boolean }) {
  const lines = costLines(result, assumptions, won)
  return <div className="bt-assume">
    <ul aria-label="반영 기준">{lines.map(line => <li key={line.label} data-applied={line.applied}><b>{line.label}</b> {line.applied ? '반영' : '미반영'}</li>)}</ul>
    <InfoTip label="반영된 수수료·세금·환율·배당 기준">
      {lines.map(line => <p key={line.label}><strong>{line.label}</strong> {line.text}</p>)}
      <p>일봉 기준: {assumptions.basis}</p>
      {assumptions.tax.source && <p>세율 출처: {assumptions.tax.source}. 세율의 적용 시점(양도 시기)은 법상 결제일이며, 여기서는 체결일에 적용했습니다.</p>}
      <p>확인하지 못한 값은 추정해 넣지 않고 미반영으로 표시합니다.</p>
    </InfoTip>
  </div>
}

function Trades({ trades, market, strategy }: { trades: BacktestTrade[]; market: Market; strategy: string }) {
  const money = (value: number) => formatMoney(value, currency(market))
  return <div className="discovery-scroll"><table className="discovery-table bt-trades">
    <thead><tr><th scope="col">매수일(체결)</th><th scope="col">매수가</th><th scope="col">매도일(체결)</th><th scope="col">매도가</th><th scope="col">수량</th><th scope="col">손익</th><th scope="col">수익률</th><th scope="col">근거</th></tr></thead>
    <tbody>{trades.map(trade => <tr key={trade.entryDate}>
      <td className="num">{trade.entryDate}</td><td className="num">{money(trade.entryPrice)}</td>
      <td className="num">{trade.open ? '보유 중' : trade.exitDate}</td><td className="num">{money(trade.exitPrice)}{trade.open && <small> (최종 종가)</small>}</td>
      <td className="num">{trade.shares.toLocaleString('ko-KR')}</td>
      <td className={'num ' + tone(trade.pnl)}>{formatMoney(trade.pnl, currency(market), true)}</td><td className={'num ' + tone(trade.percent)}>{percent(trade.percent)}</td>
      <td className="discovery-reason">{strategyName(strategy)} 신호 확인 다음 거래일 시가 매수{trade.open ? '' : ' · ' + (exitNames[trade.exitReason ?? ''] ?? '') + ' 확인 다음 거래일 시가 매도'}</td>
    </tr>)}</tbody>
  </table></div>
}

function Comparison({ outcome, onPick }: { outcome: Ok; onPick: (id: string) => void }) {
  const { comparison, result } = outcome
  if (comparison.status !== 'ok') return null
  const hold = comparison.rows.find(row => row.id === 'hold')!
  return <section className="panel bt-result" aria-label="전략별 비교">
    <header className="panel-heading"><h2>전략별 비교{outcome.won?.status === 'ok' ? ' (달러 기준)' : ''}</h2>
      <InfoTip label="전략별 비교 기준"><p>같은 종목·같은 기간·같은 비용으로 자동발굴 7개 전략과 단순 보유를 같은 체결 규칙(다음 거래일 시가)으로 계산했습니다. 초과수익률은 단순 보유 대비입니다.</p>
        <p>전략 신호가 적은 종목은 거래가 0건일 수 있고, 이 경우 수익률 0%는 “신호 없음”이지 성과가 아닙니다.</p></InfoTip></header>
    <div className="discovery-scroll"><table className="discovery-table bt-compare">
      <thead><tr><th scope="col">전략</th><th scope="col">수익률</th><th scope="col">초과수익률</th><th scope="col">MDD</th><th scope="col">거래</th><th scope="col">승률</th><th scope="col">손익비</th><th scope="col">샤프</th><th scope="col"><span className="sr-only">보기</span></th></tr></thead>
      <tbody>{comparison.rows.map(row => {
        const metrics = row.metrics, excess = metrics.returnPercent - hold.metrics.returnPercent
        return <tr key={row.id} aria-current={row.id === result.params.strategy || undefined}>
          <th scope="row">{strategyName(row.id)}</th>
          <td className={'num ' + tone(metrics.returnPercent)}>{percent(metrics.returnPercent)}</td>
          <td className={'num ' + tone(excess)}>{row.id === 'hold' ? '—' : financialPercent(excess, true).replace('%', '%p')}</td>
          <td className="num">{percent(metrics.maxDrawdownPercent)}</td>
          <td className="num">{row.id === 'hold' ? '—' : metrics.trades + (metrics.openTrades ? '+1' : '')}</td>
          <td className="num">{row.id === 'hold' || metrics.winRatePercent === null ? '—' : financialPercent(metrics.winRatePercent)}</td>
          <td className="num">{row.id === 'hold' || metrics.payoff === null ? '—' : financialNumber(metrics.payoff, 2)}</td>
          <td className="num">{metrics.sharpe === null ? '—' : financialNumber(metrics.sharpe, 2)}</td>
          <td>{row.id !== 'hold' && row.id !== result.params.strategy && <button type="button" className="button button-sm" onClick={() => onPick(row.id)}>자세히</button>}</td>
        </tr>
      })}</tbody>
    </table></div>
  </section>
}

function Split({ outcome }: { outcome: Ok }) {
  const { split } = outcome
  if (!split) return null
  if (split.status !== 'ok') return <p className="bt-note" role="status">검증 구간을 나누기에 일봉이 부족합니다. {split.reason === 'insufficient-history' ? '분석 기간을 늘리거나 검증 비율을 줄여 보세요.' : ''}</p>
  const parts = [['분석 구간', split.analysis], ['검증 구간', split.validation]] as const
  return <section className="panel bt-result" aria-label="분석·검증 구간">
    <header className="panel-heading"><h2>분석 구간 · 검증 구간{outcome.won?.status === 'ok' ? ' (달러 기준)' : ''}</h2>
      <InfoTip label="구간 분리 기준"><p>전체 기간의 앞부분(분석)과 뒷부분(검증, 뒤 {split.validationPercent}%)을 각각 처음부터 새로 시작하는 독립된 백테스트로 계산했습니다. 검증 구간의 지표는 그 이전 일봉으로만 계산하고, 분석 구간은 검증 구간의 일봉을 보지 않습니다.</p>
        <p>전략의 조건은 고정이라 구간별로 조정하지 않습니다. 두 구간의 결과가 크게 다르면 한 기간에만 맞은 결과일 수 있다는 뜻입니다.</p></InfoTip></header>
    <div className="discovery-scroll"><table className="discovery-table bt-compare">
      <thead><tr><th scope="col">구간</th><th scope="col">기간</th><th scope="col">수익률</th><th scope="col">단순 보유</th><th scope="col">MDD</th><th scope="col">거래</th><th scope="col">승률</th></tr></thead>
      <tbody>{parts.map(([label, run]) => <tr key={label}>
        <th scope="row">{label}</th><td className="num">{run.window.from.slice(2)} ~ {run.window.to.slice(2)}</td>
        <td className={'num ' + tone(run.metrics.returnPercent)}>{percent(run.metrics.returnPercent)}</td><td className="num">{percent(run.holdMetrics.returnPercent)}</td>
        <td className="num">{percent(run.metrics.maxDrawdownPercent)}</td><td className="num">{run.metrics.trades + (run.metrics.openTrades ? '+1' : '')}</td>
        <td className="num">{run.metrics.winRatePercent === null ? '—' : financialPercent(run.metrics.winRatePercent)}</td></tr>)}</tbody>
    </table></div>
  </section>
}

function Result({ outcome, form, onPick }: { outcome: Ok; form: Form; onPick: (id: string) => void }) {
  const { result, benchmark, won, assumptions } = outcome, { params, window } = result
  const market = params.market
  const inWon = won?.status === 'ok' ? won : null
  const metrics = inWon ? { ...result.metrics, ...inWon.summary } : result.metrics
  const money = (value: number) => inWon ? formatMoney(value, 'KRW') : formatMoney(value, currency(market))
  const startCapital = inWon ? inWon.summary.startEquity : params.capital
  const lines = useMemo<ChartLine[]>(() => {
    const scale = (curve: { date: string; equity: number }[]) => curve.map(point => ({ time: point.date, value: (point.equity / curve[0].equity - 1) * 100 }))
    const list: ChartLine[] = [{ id: 'strategy', label: strategyName(params.strategy), color: 'var(--accent)', points: scale(inWon ? inWon.curve : result.curve) },
      { id: 'hold', label: '종목 보유', color: 'var(--muted)', points: scale(inWon ? inWon.hold : result.hold) }]
    const index = 'reason' in benchmark ? null : inWon ? inWon.benchmark : benchmark
    if (index && !('reason' in benchmark)) list.push({ id: 'index', label: benchmark.label, color: 'var(--favorite)', points: scale(index.curve) })
    return list
  }, [result, benchmark, inWon, params.strategy])
  const formatChart = useMemo(() => (value: number) => financialPercent(value, true), [])
  const holdReturn = (inWon ? lines[1].points.at(-1)!.value : result.holdMetrics.returnPercent)
  const excess = metrics.returnPercent - holdReturn
  const indexView = 'reason' in benchmark ? null : inWon ? inWon.benchmark : benchmark
  const indexExcess = indexView ? metrics.returnPercent - indexView.returnPercent : null
  const benchmarkNote = !('reason' in benchmark) ? null : benchmark.reason === 'owner-only' ? '국내 지수 비교는 소유자 계정에서만 제공합니다(KRX 이용 조건).'
    : benchmark.reason === 'period' ? '지수 데이터가 분석 기간 전체를 덮지 못해 지수 비교를 제공하지 않습니다.' : '지수 데이터를 불러오지 못해 지수 비교를 제공하지 않습니다.'
  return <>
    <section className="panel bt-result" aria-label="백테스트 결과">
      <header className="panel-heading"><h2>{outcome.name} · {strategyName(params.strategy)}</h2>
        <a className="button button-sm" href={stockHref(listingOf({ m: market, s: form.symbol }, []))}>차트 분석</a></header>
      <p className="bt-window num">{window.from} ~ {window.to} · {window.sessions}거래일 · 초기 {money(startCapital)}{inWon && ` (${formatMoney(params.capital, 'USD')} 환산)`}</p>
      <Assume result={result} assumptions={assumptions} won={!!inWon} />
      {won?.status === 'unavailable' && <p className="data-message" data-state="info" role="status">{won.reason === 'not-covered' ? '환율 자료가 분석 기간 전체를 덮지 못해 원화 환산을 제공하지 않습니다. 달러 기준 결과입니다.' : '환율을 불러오지 못해 원화 환산을 제공하지 않습니다. 달러 기준 결과입니다.'}</p>}
      {window.shortened && <p className="data-message" data-state="info" role="status">수집된 일봉이 부족해 요청한 {periodNames[form.period]}({window.requestedSessions}거래일)보다 짧은 {window.sessions}거래일을 분석했습니다. 첫 {warmup}거래일가량은 지표 계산에 쓰입니다.</p>}
      {result.data.basisBreak && <p className="data-message" data-state="info" role="status">{result.data.basisBreak}에 가격 기준이 끊겨(분할 등) 그 이후 일봉만 사용했습니다.</p>}
      <dl className="bt-stats">
        <Stat strong label="누적 수익률" value={percent(metrics.returnPercent)} tone={tone(metrics.returnPercent)} />
        <Stat strong label="최대 낙폭(MDD)" value={percent(metrics.maxDrawdownPercent)} tone={tone(metrics.maxDrawdownPercent)} tip="일별 평가금액이 직전 최고점에서 가장 크게 내려간 비율입니다." />
        <Stat strong label="승률" value={result.metrics.winRatePercent === null ? '거래 없음' : financialPercent(result.metrics.winRatePercent)} tip="청산이 끝난 거래 중 손익이 0보다 큰 비율입니다. 아직 보유 중인 포지션은 포함하지 않습니다." />
        <Stat strong label="총 거래" value={`${result.metrics.trades}건${result.metrics.openTrades ? ` (+보유 중 ${result.metrics.openTrades})` : ''}`} />
        <Stat label="최종 자산" value={money(metrics.finalEquity)} />
        <Stat label={`실현손익${inWon ? ' (달러)' : ''}`} value={formatMoney(result.metrics.realizedPnl, currency(market), true)} tone={tone(result.metrics.realizedPnl)} tip="청산한 거래의 손익 합계입니다(입력한 수수료·세금·슬리피지 반영). 보유 중 포지션의 평가손익은 제외합니다." />
        <Stat label="평균 손익비" value={result.metrics.payoff === null ? '—' : financialNumber(result.metrics.payoff, 2) + '배'} tip="평균 이익 ÷ 평균 손실(절댓값). 이익 거래와 손실 거래가 모두 있어야 계산합니다." />
        <Stat label="연환산 수익률(CAGR)" value={percent(metrics.cagrPercent)} tone={metrics.cagrPercent === null ? undefined : tone(metrics.cagrPercent)}
          tip={`기간 ${window.sessions}거래일 수익률을 1년으로 환산한 값입니다. 1년보다 짧은 기간에서는 과장되기 쉬워 참고용입니다.`} />
        <Stat label="샤프 비율" value={metrics.sharpe === null ? '—' : financialNumber(metrics.sharpe, 2)} tip="일별 평가금액 수익률의 평균 ÷ 표준편차 × √252. 무위험수익률은 0으로 둡니다." />
        <Stat label="초과수익률 (vs 종목 보유)" value={financialPercent(excess, true).replace('%', '%p')} tone={tone(excess)}
          tip="같은 종목을 같은 규칙으로 기간 시작에 사서 끝까지 보유했을 때와의 차이입니다. 같은 가격 기준·같은 비용이라 공정한 비교입니다." />
        {indexExcess !== null && <Stat label={`지수 대비 (vs ${'label' in benchmark ? benchmark.label : ''})`} value={financialPercent(indexExcess, true).replace('%', '%p')} tone={tone(indexExcess)}
          tip="지수는 배당을 뺀 가격지수이고 비용이 없습니다. 배당이 포함된 수정주가나 비용을 낸 전략과는 기준이 달라 참고용입니다." />}
      </dl>
      <PriceChart label={`전략 vs 비교 수익률 (분석 시작 전일 종가 = 0%${inWon ? ', 원화 환산' : ''})`} mode="line" height={300} lines={lines} formatPrice={formatChart} />
      <ul className="bt-legend" aria-label="범례">{lines.map(line => <li key={line.id}><i style={{ background: line.color }} aria-hidden="true" />{line.label} <b className="num">{percent(line.points.at(-1)!.value)}</b></li>)}</ul>
      {inWon && <p className="bt-note num">환율 {financialNumber(inWon.summary.startRate, 2)} → {financialNumber(inWon.summary.finalRate, 2)}원 · {inWon.source}</p>}
      {benchmarkNote && <p className="bt-note">{benchmarkNote}</p>}
      {result.pending && <p className="bt-note" role="status">{result.pending.signalDate} 마감 기준으로 {result.pending.side === 'buy' ? '매수' : '매도'} 조건이 충족돼 다음 거래일 시가에 체결될 예정입니다. 아직 거래에 포함하지 않았습니다.</p>}
      {result.skipped.length > 0 && <p className="bt-note">체결하지 못한 매수 {result.skipped.length}건이 있습니다({[...new Set(result.skipped.map(item => item.reason === 'halt' ? '거래정지·무거래일' : '자금 부족'))].join(', ')}).</p>}
    </section>
    <Comparison outcome={outcome} onPick={onPick} />
    <Split outcome={outcome} />
    <details className="panel bt-result bt-fold">
      <summary><h2>월별 수익률{inWon ? ' (달러 기준)' : ''}</h2></summary>
      <ul className="bt-months">{result.monthly.map(month => <li key={month.month}><span className="num">{month.month}</span><b className={'num ' + tone(month.percent)}>{percent(month.percent)}</b></li>)}</ul>
    </details>
    <details className="panel bt-result bt-fold">
      <summary><h2>매매 이력 {result.trades.length}건</h2></summary>
      {result.trades.length ? <Trades trades={result.trades} market={market} strategy={params.strategy} />
        : <p className="state" role="status">{params.entryMode === 'new' ? '분석 기간에 새로 충족된 신호가 없어 거래가 없습니다. 이미 충족 중인 신호에서 시작하려면 “진입 방식”을 바꿔 보세요.' : '분석 기간에 충족된 신호가 없어 거래가 없습니다.'}</p>}
      {market === 'US' && <p className="bt-note">미국 종목의 가격은 {outcome.basis}입니다. 실제 체결가와 다를 수 있습니다.</p>}
    </details>
    <p className="bt-footnote">{outcome.basis} 기준 · {result.data.lastDate}까지의 확정 일봉 · 계산 {outcome.ms}ms. 과거 성과는 미래 수익을 보장하지 않으며 매수·매도 권유가 아닙니다.</p>
  </>
}

export function Backtest({ live, signedIn }: { live: boolean; signedIn: boolean }) {
  const [form, setForm] = useState<Form>(initialForm)
  const [state, setState] = useState<{ status: 'idle' } | { status: 'loading' } | { status: 'error'; message: string } | { status: 'done'; outcome: BacktestOutcome; form: Form }>({ status: 'idle' })
  const token = useRef(0)
  const alive = useRef(true)
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm(previous => ({ ...previous, [key]: value }))
  const setMarket = (market: Market) => setForm(previous => ({ ...previous, market, symbol: '', inWon: false, ...blank(market) }))
  const entry = strategyById(form.strategy)
  useSymbolNames()
  const loading = state.status === 'loading'

  async function run(next: Form = form) {
    // One run at a time: a run in progress is not started twice, and a newer run replaces an older one whose answer is dropped.
    const code = next.symbol.trim().toUpperCase()
    if (!symbolPattern[next.market].test(code)) return setState({ status: 'error', message: next.market === 'KR' ? '종목을 검색해 선택해 주세요. 예: 삼성전자, 005930' : '종목을 검색해 선택해 주세요. 예: Apple, AAPL' })
    const [capital, feeBuy, feeSell, slipBuy, slipSell, tax, stop, take, hold] = [next.capital, next.feeBuy, next.feeSell, next.slipBuy, next.slipSell, next.tax, next.stop, next.take, next.hold].map(number)
    if (capital == null || [feeBuy, feeSell, slipBuy, slipSell, stop, take, hold].includes(undefined) || (next.taxMode === 'manual' && (tax == null))) {
      return setState({ status: 'error', message: '설정 값은 숫자로 입력해 주세요(초기 투자금 필수, 수수료·슬리피지·손절·익절은 비우면 사용 안 함, 직접 입력 세율은 숫자 필수).' })
    }
    const id = ++token.current
    setState({ status: 'loading' })
    const request: RunRequest = { strategy: next.strategy, period: next.period, capital, stopLossPercent: stop as number | null, takeProfitPercent: take as number | null,
      maxHoldDays: hold === null || hold === undefined ? null : Math.round(hold), entryMode: next.entryMode, exitOnRelease: next.exitOnRelease,
      validationPercent: next.split ? Number(next.split) : null, inWon: next.market === 'US' && next.inWon,
      costs: { feeBuy: feeBuy as number | null, feeSell: feeSell as number | null, slipBuy: slipBuy as number | null, slipSell: slipSell as number | null,
        tax: next.taxMode === 'manual' ? { mode: 'manual', percent: tax as number } : { mode: next.taxMode } } }
    const outcome = await runStockBacktest(next.market, code, request)
    if (id === token.current && alive.current) setState({ status: 'done', outcome, form: { ...next, symbol: code } })
  }
  const cancel = () => { token.current++; setState({ status: 'idle' }) }
  // A link from the auto-discovery list starts the run itself.
  const linked = useRef(Boolean(form.symbol))
  useEffect(() => { if (linked.current && live && signedIn) { linked.current = false; void run() } }, [])
  // A newer answer replaces an older one; leaving the screen drops the answer that is still on its way.
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // The row that was clicked belongs to the result on screen, so it reruns the settings of that result, not of the form being edited.
  const pick = (strategy: string) => { const next = { ...(state.status === 'done' ? state.form : form), strategy }; setForm(next); void run(next) }

  if (!live) return <p className="panel state" role="status">백테스팅은 실제 시세가 연결된 환경에서 제공합니다.</p>
  if (!signedIn) return <p className="panel state" role="status">백테스팅은 승인된 회원에게 제공합니다. 로그인해 주세요.</p>
  return <>
    <section className="panel bt-form" aria-label="백테스트 설정">
      <header className="panel-heading"><h2>전략 백테스트</h2>
        <InfoTip label="백테스트 기준">
          <p>선택한 자동발굴 전략을 과거 확정 일봉에 적용해 거래를 흉내 내는 계산입니다. 자동 주문이나 실제 매매는 하지 않습니다.</p>
          <p><strong>체결</strong> 신호는 그날 종가를 확인한 뒤, 다음 거래일 시가로 체결합니다. 신호가 난 종가로는 체결하지 않습니다. 체결가는 그날의 고가·저가 안에서만 움직입니다.</p>
          <p><strong>청산</strong> 신호 해제·손절·익절·보유 기간은 종가로 판단하고 다음 거래일 시가로 체결합니다. 갭으로 손절선을 넘으면 손절가가 아니라 시가로 체결됩니다. 거래정지일에는 체결하지 않습니다.</p>
          <p><strong>자금</strong> 한 번에 한 종목, 가능한 현금 전부로 정수 주식 수만 매수합니다. 현금 이자는 없습니다.</p>
          <p><strong>비용</strong> 수수료·슬리피지는 입력한 값만 반영하고 비우면 미반영입니다(증권사마다 달라 기본값을 두지 않습니다). 국내 매도세는 매도일·시장별 법정 세율표를 쓰거나 직접 입력할 수 있습니다. 결과의 ⓘ에 실제 반영된 기준이 표시됩니다.</p>
          <p><strong>가격</strong> 국내는 분할 미반영 종가라 가격이 하루 ±30%를 넘게 끊기면 그 이후 일봉만 씁니다. 미국은 수정 종가(Yahoo는 분할·배당 반영, 소유자 토스는 분할만 반영)이며 배당을 따로 더하지 않습니다.</p>
          <p><strong>한계</strong> 현재 상장된 종목만 고를 수 있어 상장폐지 종목은 빠집니다(생존 편향). 한 종목을 대상으로 하며, 거래량이 적은 종목의 체결 가능성은 반영하지 않습니다.</p>
          <p>전략 조건은 자동발굴과 같은 코드를 씁니다. 지표 계산에 약 {warmup}거래일이 먼저 필요해 일봉이 짧으면 기간이 줄어들 수 있습니다.</p>
        </InfoTip>
      </header>
      <form className="bt-grid" onSubmit={event => { event.preventDefault(); if (!loading) void run() }}>
        <div className="segmented segmented-sm" role="group" aria-label="시장">
          {([['KR', '국내'], ['US', '미국']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={form.market === id} onClick={() => setMarket(id)}>{label}</button>)}
        </div>
        <div className="bt-symbol"><StockPicker live={live} onlyMarket={form.market} allowTicker
          value={form.symbol ? { market: form.market, exchange: form.market === 'KR' ? 'XKRX' : 'US', symbol: form.symbol, currency: currency(form.market),
            name: cachedName({ market: form.market, symbol: form.symbol }) ?? form.symbol } : null}
          onPick={stock => set('symbol', stock.symbol)} onType={() => set('symbol', '')} /></div>
        <Field label="전략"><select value={form.strategy} onChange={event => set('strategy', event.target.value)}>
          {strategies.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
        <div className="segmented segmented-sm" role="group" aria-label="분석 기간">
          {(Object.keys(backtestConfig.periods) as Period[]).map(id => <button key={id} type="button" aria-pressed={form.period === id} onClick={() => set('period', id)}>{periodNames[id]}</button>)}
        </div>
        <Field label={`초기 투자금 (${form.market === 'KR' ? '원' : '달러'})`}><input value={form.capital} inputMode="decimal" onChange={event => set('capital', event.target.value)} /></Field>
        {loading ? <button type="button" className="button" onClick={cancel}>취소</button>
          : <button type="submit" className="button button-primary">백테스트 실행</button>}
      </form>
      {entry && <details className="bt-rules"><summary>{entry.name} 조건</summary><ul>{entry.rules.map(rule => <li key={rule}>{rule}</li>)}</ul></details>}
      <details className="bt-advanced">
        <summary>비용·매도 조건·검증</summary>
        <div className="bt-grid bt-grid-sm">
          <Field label="매수 수수료 (%)" hint="비우면 미반영"><input value={form.feeBuy} inputMode="decimal" placeholder="예: 0.015" onChange={event => set('feeBuy', event.target.value)} /></Field>
          <Field label="매도 수수료 (%)" hint="비우면 미반영"><input value={form.feeSell} inputMode="decimal" placeholder="예: 0.015" onChange={event => set('feeSell', event.target.value)} /></Field>
          <Field label="슬리피지 매수 (%)" hint="비우면 미반영"><input value={form.slipBuy} inputMode="decimal" placeholder="예: 0.1" onChange={event => set('slipBuy', event.target.value)} /></Field>
          <Field label="슬리피지 매도 (%)" hint="비우면 미반영"><input value={form.slipSell} inputMode="decimal" placeholder="예: 0.1" onChange={event => set('slipSell', event.target.value)} /></Field>
          <div className="segmented segmented-sm" role="group" aria-label="매도 세금">
            {(form.market === 'KR' ? [['auto', '법정 세율표'], ['manual', '직접 입력'], ['none', '미반영']] : [['none', '미반영'], ['manual', '직접 입력']] as const).map(([id, label]) =>
              <button key={id} type="button" aria-pressed={form.taxMode === id} onClick={() => set('taxMode', id as TaxMode)}>{label}</button>)}
          </div>
          {form.taxMode === 'manual' && <Field label="매도 세금 (%)"><input value={form.tax} inputMode="decimal" placeholder="예: 0.2" onChange={event => set('tax', event.target.value)} /></Field>}
          <Field label="손절 (%)" hint="비우면 사용 안 함"><input value={form.stop} inputMode="decimal" placeholder="예: 7" onChange={event => set('stop', event.target.value)} /></Field>
          <Field label="익절 (%)" hint="비우면 사용 안 함"><input value={form.take} inputMode="decimal" placeholder="예: 15" onChange={event => set('take', event.target.value)} /></Field>
          <Field label="최대 보유일" hint="비우면 사용 안 함"><input value={form.hold} inputMode="numeric" placeholder="예: 20" onChange={event => set('hold', event.target.value)} /></Field>
          <div className="segmented segmented-sm" role="group" aria-label="진입 방식">
            {([['new', '신규 충족만'], ['met', '충족 중이면 진입']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={form.entryMode === id} onClick={() => set('entryMode', id)}>{label}</button>)}
          </div>
          <label className="bt-check"><input type="checkbox" checked={form.exitOnRelease} onChange={event => set('exitOnRelease', event.target.checked)} /> 신호가 해제되면 매도</label>
          <div className="segmented segmented-sm" role="group" aria-label="검증 구간">
            {([['', '구간 분리 안 함'], ['20', '검증 20%'], ['30', '검증 30%']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={form.split === id} onClick={() => set('split', id)}>{label}</button>)}
          </div>
          {form.market === 'US' && <label className="bt-check"><input type="checkbox" checked={form.inWon} onChange={event => set('inWon', event.target.checked)} /> 원화로 환산 (일별 참고환율)</label>}
        </div>
        <p className="bt-note">수수료·슬리피지는 증권사마다 달라 기본값을 두지 않습니다. 비워 두면 반영하지 않으며, 결과의 ⓘ에 반영 여부가 표시됩니다. 국내 세금은 매도일·시장별 법정 세율표를 기본으로 씁니다.</p>
      </details>
    </section>
    {state.status === 'idle' && <p className="state" role="status">종목과 전략을 고르고 실행하면 과거 일봉으로 거래를 흉내 낸 결과를 보여 드립니다.</p>}
    {loading && <LoadingSkeleton message="일봉을 불러와 계산하는 중입니다." shape="rows" />}
    {state.status === 'error' && <p className="panel state" role="alert">{state.message}</p>}
    {state.status === 'done' && (state.outcome.status === 'ok' ? <Result outcome={state.outcome} form={state.form} onPick={pick} />
      : <p className="panel state" role="status">{unavailableMessage(state.outcome.reason)}{state.outcome.reason === 'insufficient-history' && ` (지표 계산에 약 ${warmup}거래일 이상이 필요합니다)`}</p>)}
  </>
}
