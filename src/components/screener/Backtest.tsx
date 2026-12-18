import { useEffect, useMemo, useRef, useState } from 'react'
import { backtestConfig, defaultCapital, defaultCosts, runStockBacktest, unavailableMessage, type BacktestOutcome, type BacktestTrade } from '../../services/backtest'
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
/** Trading days of history the strategies need before their first judgement (the discovery rule). */
const warmup = 120
const periodNames: Record<Period, string> = { '3M': '3개월', '6M': '6개월', '1Y': '1년' }
const symbolPattern: Record<Market, RegExp> = { KR: /^[0-9A-Z]{6}$/, US: /^[A-Z][A-Z0-9-]{0,15}$/ }
const exitNames: Record<string, string> = { release: '신호 해제', stop: '손절', take: '익절', 'hold-days': '보유 기간 만료' }
const currency = (market: Market) => market === 'KR' ? 'KRW' : 'USD'
const tone = (value: number) => !value ? 'flat' : value > 0 ? 'up' : 'down'
const percent = (value: number | null) => value === null ? '—' : financialPercent(value, true)

type Form = { market: Market; symbol: string; strategy: string; period: Period; capital: string; fee: string; tax: string; slip: string
  stop: string; take: string; hold: string; entryMode: 'new' | 'met'; exitOnRelease: boolean }
const costsOf = (market: Market) => ({ capital: String(defaultCapital[market]), fee: String(defaultCosts[market].feePercent), tax: String(defaultCosts[market].taxPercent),
  slip: String(defaultCosts[market].slippagePercent) })
/** Settings named in the address (a link from the auto-discovery list), removed once read. */
function entryForm(): Partial<Form> {
  const query = new URLSearchParams(location.search)
  const market = query.get('market') === 'US' ? 'US' : query.get('market') === 'KR' ? 'KR' : undefined
  const symbol = query.get('symbol')?.toUpperCase(), strategy = query.get('strategy')
  if (!market || !symbol || !symbolPattern[market].test(symbol)) return {}
  for (const key of ['market', 'symbol', 'strategy']) query.delete(key)
  const rest = query.toString()
  history.replaceState(history.state, '', location.pathname + (rest ? '?' + rest : '') + location.hash)
  return { market, symbol, ...(strategies.some(item => item.id === strategy) && { strategy: strategy! }), ...costsOf(market) }
}
const initialForm = (): Form => ({ market: 'KR', symbol: '', strategy: 'uptrend', period: '6M', ...costsOf('KR'), stop: '', take: '', hold: '', entryMode: 'new', exitOnRelease: true, ...entryForm() })

/** Empty means "not set"; anything else must be a plain number, or the run is not started. */
const number = (text: string): number | null | undefined => text.trim() === '' ? null : /^\d+(\.\d+)?$/.test(text.trim()) ? Number(text) : undefined

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
}

function Stat({ label, value, tone: toneName, tip, strong }: { label: string; value: string; tone?: string; tip?: string; strong?: boolean }) {
  return <div className="bt-stat" data-strong={strong || undefined}><dt>{label}{tip && <InfoTip label={label}><p>{tip}</p></InfoTip>}</dt><dd className={'num ' + (toneName ?? '')}>{value}</dd></div>
}

function Trades({ trades, market, strategy }: { trades: BacktestTrade[]; market: Market; strategy: string }) {
  const money = (value: number) => formatMoney(value, currency(market))
  const entry = strategyById(strategy)
  return <div className="discovery-scroll"><table className="discovery-table bt-trades">
    <thead><tr><th scope="col">매수일(체결)</th><th scope="col">매수가</th><th scope="col">매도일(체결)</th><th scope="col">매도가</th><th scope="col">수량</th><th scope="col">손익</th><th scope="col">수익률</th><th scope="col">근거</th></tr></thead>
    <tbody>{trades.map(trade => <tr key={trade.entryDate}>
      <td className="num">{trade.entryDate}</td><td className="num">{money(trade.entryPrice)}</td>
      <td className="num">{trade.open ? '보유 중' : trade.exitDate}</td><td className="num">{money(trade.exitPrice)}{trade.open && <small> (최종 종가)</small>}</td>
      <td className="num">{trade.shares.toLocaleString('ko-KR')}</td>
      <td className={'num ' + tone(trade.pnl)}>{formatMoney(trade.pnl, currency(market), true)}</td><td className={'num ' + tone(trade.percent)}>{percent(trade.percent)}</td>
      <td className="discovery-reason">{entry?.name} 신호 확인 다음 거래일 시가 매수{trade.open ? '' : ' · ' + (exitNames[trade.exitReason ?? ''] ?? '') + ' 확인 다음 거래일 시가 매도'}</td>
    </tr>)}</tbody>
  </table></div>
}

function Result({ outcome, form }: { outcome: Extract<BacktestOutcome, { status: 'ok' }>; form: Form }) {
  const { result, benchmark } = outcome, { metrics, params, window } = result
  const market = params.market, money = (value: number) => formatMoney(value, currency(market))
  const lines = useMemo<ChartLine[]>(() => {
    const scale = (curve: { date: string; equity: number }[]) => curve.map(point => ({ time: point.date, value: (point.equity / params.capital - 1) * 100 }))
    const list: ChartLine[] = [{ id: 'strategy', label: '전략', color: 'var(--accent)', points: scale(result.curve) },
      { id: 'hold', label: '종목 보유', color: 'var(--muted)', points: scale(result.hold) }]
    if (!('reason' in benchmark)) list.push({ id: 'index', label: benchmark.label, color: 'var(--favorite)', points: scale(benchmark.curve) })
    return list
  }, [result, benchmark, params.capital])
  const formatChart = useMemo(() => (value: number) => financialPercent(value, true), [])
  const holdReturn = (result.hold.at(-1)!.equity / params.capital - 1) * 100
  const reference = 'reason' in benchmark ? { label: '종목 보유', value: holdReturn } : { label: benchmark.label, value: benchmark.returnPercent }
  const excess = metrics.returnPercent - reference.value
  const benchmarkNote = !('reason' in benchmark) ? null : benchmark.reason === 'owner-only' ? '국내 지수 비교는 소유자 계정에서만 제공합니다(KRX 이용 조건).'
    : benchmark.reason === 'period' ? '지수 데이터가 분석 기간 전체를 덮지 못해 지수 비교를 제공하지 않습니다.' : '지수 데이터를 불러오지 못해 지수 비교를 제공하지 않습니다.'
  return <>
    <section className="panel bt-result" aria-label="백테스트 결과">
      <header className="panel-heading"><h2>{outcome.name} · {strategyById(params.strategy)?.name}</h2>
        <a className="button button-sm" href={stockHref(listingOf({ m: market, s: form.symbol }, []))}>차트 분석</a></header>
      <p className="bt-window num">{window.from} ~ {window.to} · {window.sessions}거래일 · 초기 {money(params.capital)}</p>
      {window.shortened && <p className="data-message" data-state="info" role="status">수집된 일봉이 부족해 요청한 {periodNames[form.period]}({window.requestedSessions}거래일)보다 짧은 {window.sessions}거래일을 분석했습니다. 첫 {warmup}거래일가량은 지표 계산에 쓰입니다.</p>}
      {result.data.basisBreak && <p className="data-message" data-state="info" role="status">{result.data.basisBreak}에 가격 기준이 끊겨(분할 등) 그 이후 일봉만 사용했습니다.</p>}
      <dl className="bt-stats">
        <Stat strong label="누적 수익률" value={percent(metrics.returnPercent)} tone={tone(metrics.returnPercent)} />
        <Stat strong label="최대 낙폭(MDD)" value={percent(metrics.maxDrawdownPercent)} tone={tone(metrics.maxDrawdownPercent)} tip="일별 평가금액이 직전 최고점에서 가장 크게 내려간 비율입니다." />
        <Stat strong label="승률" value={metrics.winRatePercent === null ? '거래 없음' : financialPercent(metrics.winRatePercent)} tip="청산이 끝난 거래 중 손익이 0보다 큰 비율입니다. 아직 보유 중인 포지션은 포함하지 않습니다." />
        <Stat strong label="총 거래" value={`${metrics.trades}건${metrics.openTrades ? ` (+보유 중 ${metrics.openTrades})` : ''}`} />
        <Stat label="최종 자산" value={money(metrics.finalEquity)} />
        <Stat label="실현손익" value={formatMoney(metrics.realizedPnl, currency(market), true)} tone={tone(metrics.realizedPnl)} tip="청산한 거래의 손익 합계입니다(수수료·세금·슬리피지 반영). 보유 중 포지션의 평가손익은 제외합니다." />
        <Stat label="평균 손익비" value={metrics.payoff === null ? '—' : financialNumber(metrics.payoff, 2) + '배'} tip="평균 이익 ÷ 평균 손실(절댓값). 이익 거래와 손실 거래가 모두 있어야 계산합니다." />
        <Stat label="연환산 수익률(CAGR)" value={percent(metrics.cagrPercent)} tone={metrics.cagrPercent === null ? undefined : tone(metrics.cagrPercent)}
          tip={`기간 ${window.sessions}거래일 수익률을 1년으로 환산한 값입니다. 1년보다 짧은 기간에서는 과장되기 쉬워 참고용입니다.`} />
        <Stat label="샤프 비율" value={metrics.sharpe === null ? '—' : financialNumber(metrics.sharpe, 2)} tip="일별 평가금액 수익률의 평균 ÷ 표준편차 × √252. 무위험수익률은 0으로 둡니다." />
        <Stat label={`초과수익률 (vs ${reference.label})`} value={financialPercent(excess, true).replace('%', '%p')} tone={tone(excess)} />
      </dl>
      <PriceChart label="전략 vs 비교 수익률 (분석 시작 전일 종가 = 0%)" mode="line" height={300} lines={lines} formatPrice={formatChart} />
      <ul className="bt-legend" aria-label="범례">{lines.map(line => <li key={line.id}><i style={{ background: line.color }} aria-hidden="true" />{line.label} <b className="num">{percent(line.points.at(-1)!.value)}</b></li>)}</ul>
      {benchmarkNote && <p className="bt-note">{benchmarkNote}</p>}
      {result.pending && <p className="bt-note" role="status">{result.pending.signalDate} 마감 기준으로 {result.pending.side === 'buy' ? '매수' : '매도'} 조건이 충족돼 다음 거래일 시가에 체결될 예정입니다. 아직 거래에 포함하지 않았습니다.</p>}
      {result.skipped.length > 0 && <p className="bt-note">자금이 부족해 건너뛴 매수 {result.skipped.length}건이 있습니다.</p>}
    </section>
    <section className="panel bt-result" aria-label="월별 수익률">
      <header className="panel-heading"><h2>월별 수익률</h2></header>
      <ul className="bt-months">{result.monthly.map(month => <li key={month.month}><span className="num">{month.month}</span><b className={'num ' + tone(month.percent)}>{percent(month.percent)}</b></li>)}</ul>
    </section>
    <section className="panel bt-result" aria-label="매매 이력">
      <header className="panel-heading"><h2>매매 이력</h2></header>
      {result.trades.length ? <Trades trades={result.trades} market={market} strategy={params.strategy} />
        : <p className="state" role="status">{params.entryMode === 'new' ? '분석 기간에 새로 충족된 신호가 없어 거래가 없습니다. 이미 충족 중인 신호에서 시작하려면 “진입 방식”을 바꿔 보세요.' : '분석 기간에 충족된 신호가 없어 거래가 없습니다.'}</p>}
    </section>
    <p className="bt-footnote">{outcome.basis} 기준 · {result.data.lastDate}까지의 확정 일봉 · 계산 {outcome.ms}ms. 과거 성과는 미래 수익을 보장하지 않으며 매수·매도 권유가 아닙니다.</p>
  </>
}

export function Backtest({ live, signedIn }: { live: boolean; signedIn: boolean }) {
  const [form, setForm] = useState<Form>(initialForm)
  const [state, setState] = useState<{ status: 'idle' } | { status: 'loading' } | { status: 'error'; message: string } | { status: 'done'; outcome: BacktestOutcome; form: Form }>({ status: 'idle' })
  const token = useRef(0)
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm(previous => ({ ...previous, [key]: value }))
  const setMarket = (market: Market) => setForm(previous => ({ ...previous, market, symbol: '', ...costsOf(market) }))
  const entry = strategyById(form.strategy)

  async function run(next: Form = form) {
    const code = next.symbol.trim().toUpperCase()
    if (!symbolPattern[next.market].test(code)) return setState({ status: 'error', message: next.market === 'KR' ? '종목코드 6자리를 입력해 주세요. 예: 005930' : '미국 티커를 입력해 주세요. 예: AAPL' })
    const [capital, fee, tax, slip, stop, take, hold] = [next.capital, next.fee, next.tax, next.slip, next.stop, next.take, next.hold].map(number)
    if (capital === null || capital === undefined || fee == null || tax == null || slip == null || stop === undefined || take === undefined || hold === undefined) {
      return setState({ status: 'error', message: '설정 값은 숫자로 입력해 주세요(초기 투자금·수수료·세금·슬리피지는 필수).' })
    }
    const id = ++token.current
    setState({ status: 'loading' })
    // One run at a time: a newer request replaces the older one, whose answer is dropped.
    const outcome = await runStockBacktest(next.market, code, { strategy: next.strategy, period: next.period, capital, feePercent: fee, taxPercent: tax, slippagePercent: slip,
      stopLossPercent: stop, takeProfitPercent: take, maxHoldDays: hold === null ? null : Math.round(hold), entryMode: next.entryMode, exitOnRelease: next.exitOnRelease })
    if (id === token.current) setState({ status: 'done', outcome, form: { ...next, symbol: code } })
  }
  // A link from the auto-discovery list starts the run itself.
  const linked = useRef(Boolean(form.symbol))
  useEffect(() => { if (linked.current && live && signedIn) { linked.current = false; void run() } }, [])

  if (!live) return <p className="panel state" role="status">백테스팅은 실제 시세가 연결된 환경에서 제공합니다.</p>
  if (!signedIn) return <p className="panel state" role="status">백테스팅은 승인된 회원에게 제공합니다. 로그인해 주세요.</p>
  return <>
    <section className="panel bt-form" aria-label="백테스트 설정">
      <header className="panel-heading"><h2>전략 백테스트</h2>
        <InfoTip label="백테스트 기준">
          <p>선택한 자동발굴 전략을 과거 확정 일봉에 적용해 거래를 흉내 내는 계산입니다. 자동 주문이나 실제 매매는 하지 않습니다.</p>
          <p><strong>체결</strong> 신호는 그날 종가를 확인한 뒤, 다음 거래일 시가로 체결합니다. 신호가 난 종가로는 체결하지 않습니다.</p>
          <p><strong>청산</strong> 신호 해제·손절·익절·보유 기간은 종가로 판단하고 다음 거래일 시가로 체결합니다. 갭으로 손절선을 넘으면 손절가가 아니라 시가로 체결됩니다.</p>
          <p><strong>자금</strong> 한 번에 한 종목, 가능한 현금 전부로 정수 주식 수만 매수합니다. 현금 이자는 없습니다.</p>
          <p><strong>비용</strong> 수수료는 매수·매도 양쪽, 세금은 매도에만 적용하고 슬리피지는 체결가를 불리하게 움직입니다. 기본값은 수정할 수 있는 시작값이며 실제 증권사 조건과 다를 수 있습니다.</p>
          <p><strong>가격</strong> 국내는 분할 미반영 종가라 가격이 하루 ±30%를 넘게 끊기면 그 이후 일봉만 씁니다. 미국은 수정 종가(Yahoo는 분할·배당 반영, 소유자 토스는 분할 반영)이며 환율은 적용하지 않습니다.</p>
          <p><strong>한계</strong> 현재 상장된 종목만 고를 수 있어 상장폐지 종목은 빠집니다(생존 편향). 한 종목을 대상으로 하며, 거래량이 적은 종목의 체결 가능성은 반영하지 않습니다.</p>
          <p>전략 조건은 자동발굴과 같은 코드를 씁니다. 지표 계산에 약 {warmup}거래일이 먼저 필요해 일봉이 짧으면 기간이 줄어들 수 있습니다.</p>
        </InfoTip>
      </header>
      <form className="bt-grid" onSubmit={event => { event.preventDefault(); void run() }}>
        <div className="segmented segmented-sm" role="group" aria-label="시장">
          {([['KR', '국내'], ['US', '미국']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={form.market === id} onClick={() => setMarket(id)}>{label}</button>)}
        </div>
        <Field label={form.market === 'KR' ? '종목코드' : '티커'}>
          <input value={form.symbol} onChange={event => set('symbol', event.target.value.toUpperCase())} inputMode={form.market === 'KR' ? 'numeric' : 'text'} autoCapitalize="characters"
            autoComplete="off" spellCheck={false} maxLength={form.market === 'KR' ? 6 : 16} placeholder={form.market === 'KR' ? '005930' : 'AAPL'} aria-label="종목" />
        </Field>
        <Field label="전략"><select value={form.strategy} onChange={event => set('strategy', event.target.value)}>
          {strategies.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
        <div className="segmented segmented-sm" role="group" aria-label="분석 기간">
          {(Object.keys(backtestConfig.periods) as Period[]).map(id => <button key={id} type="button" aria-pressed={form.period === id} onClick={() => set('period', id)}>{periodNames[id]}</button>)}
        </div>
        <Field label={`초기 투자금 (${form.market === 'KR' ? '원' : '달러'})`}><input value={form.capital} inputMode="decimal" onChange={event => set('capital', event.target.value)} /></Field>
        <button type="submit" className="button button-primary" disabled={state.status === 'loading'}>{state.status === 'loading' ? '계산 중…' : '백테스트 실행'}</button>
      </form>
      {entry && <details className="bt-rules"><summary>{entry.name} 조건</summary><ul>{entry.rules.map(rule => <li key={rule}>{rule}</li>)}</ul></details>}
      <details className="bt-advanced">
        <summary>비용·매도 조건</summary>
        <div className="bt-grid bt-grid-sm">
          <Field label="수수료 (%, 매수·매도)"><input value={form.fee} inputMode="decimal" onChange={event => set('fee', event.target.value)} /></Field>
          <Field label="매도 세금 (%)"><input value={form.tax} inputMode="decimal" onChange={event => set('tax', event.target.value)} /></Field>
          <Field label="슬리피지 (%, 한쪽)"><input value={form.slip} inputMode="decimal" onChange={event => set('slip', event.target.value)} /></Field>
          <Field label="손절 (%)" hint="비우면 사용 안 함"><input value={form.stop} inputMode="decimal" placeholder="예: 7" onChange={event => set('stop', event.target.value)} /></Field>
          <Field label="익절 (%)" hint="비우면 사용 안 함"><input value={form.take} inputMode="decimal" placeholder="예: 15" onChange={event => set('take', event.target.value)} /></Field>
          <Field label="최대 보유일" hint="비우면 사용 안 함"><input value={form.hold} inputMode="numeric" placeholder="예: 20" onChange={event => set('hold', event.target.value)} /></Field>
          <div className="segmented segmented-sm" role="group" aria-label="진입 방식">
            {([['new', '신규 충족만'], ['met', '충족 중이면 진입']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={form.entryMode === id} onClick={() => set('entryMode', id)}>{label}</button>)}
          </div>
          <label className="bt-check"><input type="checkbox" checked={form.exitOnRelease} onChange={event => set('exitOnRelease', event.target.checked)} /> 신호가 해제되면 매도</label>
        </div>
        <p className="bt-note">기본값: 신규 충족 시 매수, 신호 해제 시 매도, 손절·익절·보유일 제한 없음. 비용은 {form.market === 'KR' ? '수수료 0.015%, 매도세 0.18%, 슬리피지 0.1%' : '수수료 0.1%, 세금 없음, 슬리피지 0.1%'}에서 시작합니다.</p>
      </details>
    </section>
    {state.status === 'idle' && <p className="state" role="status">종목과 전략을 고르고 실행하면 과거 일봉으로 거래를 흉내 낸 결과를 보여 드립니다.</p>}
    {state.status === 'loading' && <LoadingSkeleton message="일봉을 불러와 계산하는 중입니다." shape="rows" />}
    {state.status === 'error' && <p className="panel state" role="alert">{state.message}</p>}
    {state.status === 'done' && (state.outcome.status === 'ok' ? <Result outcome={state.outcome} form={state.form} />
      : <p className="panel state" role="status">{unavailableMessage(state.outcome.reason)}{state.outcome.reason === 'insufficient-history' && ` (지표 계산에 약 ${warmup}거래일 이상이 필요합니다)`}</p>)}
  </>
}
