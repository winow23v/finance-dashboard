import { useCallback, useEffect, useRef, useState } from 'react'
import { ProgressiveList } from '../ui/ProgressiveList'
import { toast } from 'sonner'
import { strategies } from '../../services/discovery'
import {
  autoMessage, controlAutoAccount, createAutoAccount, holdLabels, loadAutoTrading, modeLabels, noteLabels, marketStatus, orderStatusLabels, reasonLabels, setAutoMode, statusLabels, summaryOf,
  type AutoAccount, type AutoDraft, type AutoOrder, type AutoView,
} from '../../services/autotradeApi'
import { financialNumber, financialPercent } from '../../services/financialNumbers'
import { formatMoney } from '../../services/money'
import { ConfirmForm } from '../portfolio/AccountDialogs'
import { Dialog } from '../Dialog'
import { InfoTip } from '../InfoTip'
import { LoadingSkeleton } from '../LoadingSkeleton'
import { useMarketClock } from '../../services/useMarketClock'

const tone = (value: number | null | undefined) => !value ? 'flat' : value > 0 ? 'up' : 'down'

/** The owner's paper auto-trading account: what the server runs on its own, and the buttons that start, pause and stop it. */
export function AutoTrading({ userId }: { userId: string }) {
  const [view, setView] = useState<AutoView>()
  const [failed, setFailed] = useState(false)
  const [message, setMessage] = useState('')
  const [confirm, setConfirm] = useState<{ kind: 'stop' | 'paper'; id: string } | null>(null)
  const busy = useRef(false)
  const clock = useMarketClock()
  const closed = { KR: clock.kr.id === 'holiday', US: clock.us.label === '휴장' }
  const load = useCallback(() => loadAutoTrading(userId).then(next => { setView(next); setFailed(false) }, () => setFailed(true)), [userId])
  useEffect(() => {
    void load()
    const timer = window.setInterval(() => { if (!document.hidden) void load() }, 60_000)
    window.addEventListener('focus', load)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', load) }
  }, [load])
  // Every live account is shown, each with its own controls: the server keeps trading one even when it is not the newest.
  const lives = view?.accounts.filter(account => account.status !== 'stopped') ?? []
  const freeMarkets = (['KR', 'US'] as const).filter(market => !lives.some(account => account.market === market))
  const target = confirm && lives.find(account => account.id === confirm.id)
  const act = (work: () => Promise<unknown>, done?: string) => {
    if (busy.current) return Promise.resolve()
    busy.current = true
    setMessage('')
    return work().then(() => load()).then(() => { if (done) toast(done) }, error => setMessage(autoMessage(error))).finally(() => { busy.current = false })
  }
  const info = <InfoTip label="자동매매 기준">
    <p>백테스팅과 같은 규칙입니다. 확정된 일봉 종가에서 전략 조건을 판단하고, 다음 거래일 시가에 체결합니다. 임계값은 바꾸지 않고, 미래 데이터는 참조하지 않습니다.</p>
    <p>모든 거래는 가상 자금의 모의 체결이며 실제 증권사 주문과 연결되어 있지 않습니다. 체결은 다음 거래일의 시가가 수집된 뒤 기록됩니다.</p>
    <p>일봉 수집이 최신이 아니거나 일부만 끝난 날, 거래정지 종목, 현금 부족·보유 한도 초과는 주문을 내지 않고 이유와 함께 보류로 기록합니다.</p>
  </InfoTip>
  return <section className="panel autotrade" aria-labelledby="autotrade-title">
    <div className="panel-heading"><h2 id="autotrade-title">모의 자동매매 {info}</h2><p>소유자 전용 · 서버에서 실행</p></div>
    {failed && <p className="data-message" data-state="error" role="alert">자동매매 상태를 확인하지 못했습니다. 계좌가 없는 것이 아니라 확인하지 못한 상태입니다.{' '}
      <button type="button" className="button button-sm" onClick={() => { void load() }}>다시 불러오기</button></p>}
    {message && <p className="data-message" data-state="error" role="alert">{message}</p>}
    {!view ? (failed ? null : <LoadingSkeleton message="자동매매 계좌를 불러오는 중입니다." shape="rows" />)
      : <>
        {!view.enabled && <p className="data-message" role="status">서버에서 자동매매가 꺼져 있습니다. 계좌는 만들 수 있지만 시작할 수 없습니다.</p>}
        <ul className="autotrade-markets" aria-label="시장별 자동매매 상태">{(['KR', 'US'] as const).map(market => {
          const status = marketStatus(view, market)
          return <li key={market}>
            <h3>{market === 'KR' ? '국내장' : '미국장'}{closed[market] && <span className="badge">휴장</span>}</h3>
            <dl>
              <div><dt>계좌 상태</dt><dd>{status.account}{status.mode === 'dry_run' && ' · 검증 모드'}{status.mode === 'paper' && ' · 모의 체결'}</dd></div>
              <div><dt>마지막 점검</dt><dd className="num">{status.checkedAt ? new Date(status.checkedAt).toLocaleString('ko-KR') : '없음'}</dd></div>
              <div><dt>최근 분석 거래일</dt><dd className="num">{status.analyzed ?? '없음'}</dd></div>
              <div><dt>최근 결과</dt><dd>{status.result}</dd></div>
            </dl>
          </li>
        })}</ul>
        {lives.map(live => <Account key={live.id} account={live} enabled={view.enabled}
          onStart={() => act(() => controlAutoAccount(userId, live.id, 'start'), '자동매매를 시작했습니다.')}
          onPause={() => act(() => controlAutoAccount(userId, live.id, 'pause'), '일시정지했습니다.')}
          onHalt={() => act(() => controlAutoAccount(userId, live.id, 'halt'), '긴급 중지했습니다. 대기 중이던 주문은 취소되었습니다.')}
          onMode={mode => mode === 'paper' ? setConfirm({ kind: 'paper', id: live.id }) : act(() => setAutoMode(userId, live.id, mode), '검증 모드로 바꿨습니다.')}
          onStop={() => setConfirm({ kind: 'stop', id: live.id })} />)}
        {freeMarkets.length > 0 && <CreateForm key={freeMarkets.join()} markets={freeMarkets} onCreate={draft => act(() => createAutoAccount(userId, draft), '계좌를 만들었습니다. 검증 모드·일시정지 상태입니다.')} />}
        {view.accounts.filter(account => account.status === 'stopped').length > 0 && <details className="autotrade-ended"><summary>종료된 계좌 {view.accounts.filter(account => account.status === 'stopped').length}개</summary>
          {view.accounts.filter(account => account.status === 'stopped').map(account => <p key={account.id}>{account.name} · {account.market === 'KR' ? '국내' : '미국'} · 최종 {financialPercent(summaryOf(account).returnPercent, true)}</p>)}</details>}
      </>}
    {confirm?.kind === 'stop' && target && <Dialog title="자동매매 종료" onClose={() => setConfirm(null)}>
      <ConfirmForm action="종료" acknowledge="종료하면 다시 시작할 수 없고 대기 중인 주문이 취소됩니다. 기록은 남습니다." messageOf={autoMessage}
        onCancel={() => setConfirm(null)} onConfirm={async () => { await controlAutoAccount(userId, target.id, 'stop'); setConfirm(null); await load() }}>
        <p>이 계좌의 자동매매를 종료합니다. 보유 종목과 거래 기록은 그대로 보존됩니다.</p></ConfirmForm></Dialog>}
    {confirm?.kind === 'paper' && target && <Dialog title="모의 자동매매로 전환" onClose={() => setConfirm(null)}>
      <ConfirmForm action="전환" acknowledge="가상 자금으로 모의 주문과 체결이 실제로 기록됩니다. 실제 증권사 주문은 발생하지 않습니다." messageOf={autoMessage}
        onCancel={() => setConfirm(null)} onConfirm={async () => { await setAutoMode(userId, target.id, 'paper'); setConfirm(null); await load() }}>
        <p>검증 모드에서 모의 자동매매로 전환합니다. 전환 뒤에도 시작 버튼을 눌러야 실행됩니다.</p></ConfirmForm></Dialog>}
  </section>
}

function Account({ account, enabled, onStart, onPause, onHalt, onMode, onStop }: {
  account: AutoAccount; enabled: boolean; onStart: () => void; onPause: () => void; onHalt: () => void; onMode: (mode: 'dry_run' | 'paper') => void; onStop: () => void
}) {
  const money = (value: number, signed = false) => formatMoney(value, account.currency, signed)
  const summary = summaryOf(account)
  const names = account.strategies.map(id => strategies.find(item => item.id === id)?.name ?? id).join(' · ')
  const run = account.lastRun
  return <>
    <div className="autotrade-head">
      <div>
        <h3>{account.name} <span className="badge" data-state={account.status}>{statusLabels[account.status]}</span></h3>
        <p>{account.market === 'KR' ? '국내' : '미국'} · {names} · {account.symbols ? `지정 ${account.symbols.length}종목` : '자동발굴 목록 전체'}</p>
        <p>{modeLabels[account.mode]}</p>
      </div>
      <div className="member-actions">
        {account.status === 'running'
          ? <>
            <button type="button" className="button" onClick={onPause}>일시정지</button>
            <button type="button" className="button button-danger" onClick={onHalt}>긴급 중지</button></>
          : <button type="button" className="button button-primary" disabled={!enabled} onClick={onStart}>시작</button>}
        {account.status === 'paused' && <button type="button" className="button" onClick={() => onMode(account.mode === 'paper' ? 'dry_run' : 'paper')}>
          {account.mode === 'paper' ? '검증 모드로' : '모의 자동매매로'}</button>}
        <button type="button" className="button" onClick={onStop}>종료</button>
      </div>
    </div>
    {account.stopReason === 'EMERGENCY_STOP' && account.status === 'paused' && <p className="data-message" role="status">긴급 중지된 상태입니다. 시작 버튼으로 다시 실행할 수 있습니다.</p>}
    <dl className="bt-stats">
      <div className="bt-stat" data-strong><dt>총자산 <InfoTip label="총자산 기준"><p>{summary.basis === '취득가' ? '현금과 보유 종목의 취득 금액 합계입니다. 오늘 종가 평가는 일봉 수집이 끝난 뒤 서버가 기록합니다.' : `서버가 기록한 ${summary.basis} 평가입니다.`}</p></InfoTip></dt>
        <dd className="num">{money(summary.total)}<small> {summary.basis}</small></dd></div>
      <div className="bt-stat" data-strong><dt>수익률</dt><dd className={'num ' + tone(summary.returnPercent)}>{financialPercent(summary.returnPercent, true)}</dd></div>
      <div className="bt-stat"><dt>현금</dt><dd className="num">{money(account.cash)}</dd></div>
      <div className="bt-stat"><dt>초기 투자금</dt><dd className="num">{money(account.initialCash)}</dd></div>
    </dl>
    <p className="autotrade-limits">종목당 최대 {money(account.maxPerSymbol)} · 최대 {account.maxPositions}종목
      {account.stopLossPercent !== null && ` · 손절 ${account.stopLossPercent}%`}{account.takeProfitPercent !== null && ` · 익절 ${account.takeProfitPercent}%`}
      {account.maxHoldDays !== null && ` · 최대 ${account.maxHoldDays}거래일`}{account.exitOnRelease && ' · 신호 해제 시 매도'}</p>
    {run && <p className="autotrade-run">마지막 실행 {new Date(run.at).toLocaleString('ko-KR')} · 기준일 {run.date ?? '확인 불가'}{run.judged !== undefined && ` · 판단 ${run.judged}종목`} · 체결 {run.filled} · 보류 {run.held}{run.ms !== undefined && ` · ${run.ms}ms`}
      {run.notes.length > 0 && <span className="data-message" data-state="warning"> {[...new Set(run.notes)].map(note => noteLabels[note] ?? note).join(' ')}</span>}</p>}
    {!run && account.status === 'running' && <p className="autotrade-run">서버의 첫 실행을 기다리는 중입니다.</p>}
    <h3>보유 종목</h3>
    {account.positions.length === 0 ? <p className="state" role="status">보유 종목이 없습니다.</p>
      : <ProgressiveList rows={account.positions}>{positions => <ul className="order-list">{positions.map(position => <li key={position.symbol}>
        <div className="order-head"><b>{position.name ?? position.symbol}</b><span className="num">{position.symbol}</span></div>
        <p className="num">{financialNumber(position.quantity, 0)}주 · 평균 {money(position.avgPrice)} · 취득 {money(position.cost)} · {position.entryDate} 진입</p></li>)}</ul>}</ProgressiveList>}
    <h3>신호 · 체결 · 보류 이력</h3>
    {account.orders.length === 0 ? <p className="state" role="status">아직 기록된 신호가 없습니다.</p>
      : <ProgressiveList rows={account.orders}>{orders => <ul className="order-list">{orders.map(order => <OrderRow key={order.id} order={order} money={money} />)}</ul>}</ProgressiveList>}
  </>
}

function OrderRow({ order, money }: { order: AutoOrder; money: (value: number, signed?: boolean) => string }) {
  return <li>
    <div className="order-head">
      <b className={order.side === 'buy' ? 'up' : 'down'}>{order.side === 'buy' ? '매수' : '매도'}</b>
      <span>{order.name ?? order.symbol} <small className="num">{order.symbol}</small></span>
      <span className="badge" data-state={order.status}>{orderStatusLabels[order.status]}</span>
    </div>
    <p className="num">{order.signalDate} 신호 ({reasonLabels[order.reason] ?? order.reason}) · 판단 종가 {money(order.signalClose)}
      {order.status === 'filled' && order.fillPrice !== undefined && <> → {order.fillDate} 체결 {financialNumber(order.fillQuantity ?? 0, 0)}주 × {money(order.fillPrice)}
        {order.gapPercent !== undefined && <> (신호 종가 대비 {financialPercent(order.gapPercent, true)})</>}
        {order.pnl !== undefined && <> · 손익 <span className={tone(order.pnl)}>{money(order.pnl, true)}</span></>}</>}
      {order.status === 'held' && order.holdReason && ` · ${holdLabels[order.holdReason] ?? order.holdReason}`}
      {order.status === 'cancelled' && order.holdReason && ` · ${holdLabels[order.holdReason] ?? order.holdReason}`}
      {order.status === 'simulated' && ' · 검증 모드: 주문은 내지 않았습니다.'}</p>
  </li>
}

function CreateForm({ markets, onCreate }: { markets: readonly ('KR' | 'US')[]; onCreate: (draft: AutoDraft) => Promise<unknown> }) {
  const first = markets[0]
  const [form, setForm] = useState({ name: '내 자동매매', market: first as 'KR' | 'US', strategies: ['uptrend'], symbols: '', initialCash: first === 'KR' ? '10000000' : '10000', maxPerSymbol: first === 'KR' ? '2000000' : '2000',
    maxPositions: '5', stop: '', take: '', hold: '', exitOnRelease: true })
  const [error, setError] = useState('')
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm(current => ({ ...current, [key]: value }))
  const optional = (value: string) => value.trim() === '' ? null : Number(value)
  const submit = () => {
    const symbols = form.symbols.split(/[\s,]+/).map(item => item.trim().toUpperCase()).filter(Boolean)
    const draft: AutoDraft = { name: form.name.trim(), market: form.market, strategies: form.strategies, symbols: symbols.length ? symbols : null, initialCash: Number(form.initialCash),
      maxPerSymbol: Number(form.maxPerSymbol), maxPositions: Number(form.maxPositions), stopLossPercent: optional(form.stop), takeProfitPercent: optional(form.take),
      maxHoldDays: optional(form.hold), exitOnRelease: form.exitOnRelease }
    if (!draft.name || !form.strategies.length || ![draft.initialCash, draft.maxPerSymbol, draft.maxPositions].every(Number.isFinite)
      || [draft.stopLossPercent, draft.takeProfitPercent, draft.maxHoldDays].some(value => value !== null && !Number.isFinite(value))) { setError('이름, 전략, 금액과 숫자 항목을 확인해 주세요.'); return }
    setError('')
    void onCreate(draft)
  }
  const field = (label: string, children: React.ReactNode, hint?: string) => <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
  const currency = form.market === 'KR' ? '원' : '달러'
  return <form className="autotrade-form" onSubmit={event => { event.preventDefault(); submit() }}>
    <p>새 계좌는 <b>일시정지·검증 모드</b>로 만들어집니다. 신호와 예상 주문이 충분히 확인된 뒤에 직접 모의 자동매매로 전환하고 시작해 주세요.</p>
    <div className="autotrade-grid">
      {field('이름', <input value={form.name} maxLength={60} onChange={event => set('name', event.target.value)} />)}
      {field('시장', <select value={form.market} onChange={event => { const market = event.target.value as 'KR' | 'US'; setForm(current => ({ ...current, market,
        initialCash: market === 'KR' ? '10000000' : '10000', maxPerSymbol: market === 'KR' ? '2000000' : '2000', symbols: '' })) }}>
        {markets.includes('KR') && <option value="KR">국내</option>}{markets.includes('US') && <option value="US">미국 (달러 기준)</option>}</select>)}
      {field(`초기 투자금 (${currency})`, <input inputMode="decimal" value={form.initialCash} onChange={event => set('initialCash', event.target.value)} />)}
      {field(`종목당 최대 투자금 (${currency})`, <input inputMode="decimal" value={form.maxPerSymbol} onChange={event => set('maxPerSymbol', event.target.value)} />)}
      {field('최대 보유 종목 수', <input inputMode="numeric" value={form.maxPositions} onChange={event => set('maxPositions', event.target.value)} />)}
      {field('손절률 (%)', <input inputMode="decimal" placeholder="사용 안 함" value={form.stop} onChange={event => set('stop', event.target.value)} />)}
      {field('익절률 (%)', <input inputMode="decimal" placeholder="사용 안 함" value={form.take} onChange={event => set('take', event.target.value)} />)}
      {field('최대 보유 기간 (거래일)', <input inputMode="numeric" placeholder="사용 안 함" value={form.hold} onChange={event => set('hold', event.target.value)} />)}
    </div>
    <fieldset className="autotrade-strategies"><legend>전략 (하나 이상) <InfoTip label="전략 기준"><p>자동발굴·백테스팅과 같은 조건입니다. 여러 개를 고르면 그중 하나라도 충족할 때 매수 신호로 봅니다.</p></InfoTip></legend>
      {strategies.map(item => <label key={item.id} className="bt-check"><input type="checkbox" checked={form.strategies.includes(item.id)}
        onChange={event => set('strategies', event.target.checked ? [...form.strategies, item.id] : form.strategies.filter(id => id !== item.id))} /> {item.name}</label>)}</fieldset>
    {field('대상 종목', <input value={form.symbols} placeholder={form.market === 'KR' ? '예: 005930, 000660' : '예: AAPL, MSFT'} onChange={event => set('symbols', event.target.value)} />,
      '비워 두면 자동발굴 목록(거래대금 상위)에서 고릅니다.')}
    <label className="bt-check"><input type="checkbox" checked={form.exitOnRelease} onChange={event => set('exitOnRelease', event.target.checked)} /> 신호가 해제되면 매도</label>
    {error && <p className="data-message" data-state="error" role="alert">{error}</p>}
    <button type="submit" className="button button-primary">계좌 만들기</button>
  </form>
}
