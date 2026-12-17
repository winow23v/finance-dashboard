import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { loadPortfolio, portfolioView, principalOf, subscribePortfolio } from '../services/portfolioApi'
import { challengeView, loadChallenge, readChallengeDetail, subscribeChallenge } from '../services/challengeApi'
import { loadBenchmark } from '../services/benchmarkHistory'
import { getJson } from '../services/apiFinanceService'
import { parseValuationRows, valuationStats, type PeriodResult, type ValuationRow } from '../services/valuationStats'
import { DataSourceInfo } from './InfoTip'
import { RealizedPerformance } from './RealizedPerformance'
import { accountResult, challengeValuationDay, fxSplit, replayLedger, tradeStats, type ClosedTrade, type IndexIssue, type IndexReturn } from '../services/performance'
import { usePortfolio } from '../storage/usePortfolio'
import { kstText } from '../services/challenge'
import { LoadingSkeleton } from './LoadingSkeleton'
import { financialNumber, financialPercent } from '../services/financialNumbers'
import { formatMoney } from '../services/money'
import type { Transaction } from '../services/portfolio'
import type { Challenge } from '../services/challenge'

type Pick = 'real' | 'paper' | string // a challenge id
const benchmarks = [['kospi', 'KOSPI', '지수 포인트(원화 지수)'], ['kosdaq', 'KOSDAQ', '지수 포인트(원화 지수)'], ['spx', 'S&P 500', '달러 지수, 환율 미적용'], ['nasdaq', 'NASDAQ', '달러 지수, 환율 미적용']] as const
const won = (value: number | null, signed = true) => value === null ? '—' : formatMoney(value, 'KRW', signed)
const issueLabels: Record<IndexIssue, string> = { restricted: '접근 제한', 'rate-limited': '요청 한도', error: '조회 오류', insufficient: '데이터 부족', 'out-of-range': '기간 미충족' }
const tone = (value: number | null) => !value ? 'flat' : value > 0 ? 'up' : 'down'
const kstDay = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10)
const tradeText = (trade: ClosedTrade | null) => trade ? `${trade.name ?? trade.symbol} · ${trade.date} · ${formatMoney(trade.pnl, trade.currency, true)}` : '해당 거래 없음'

function Row({ label, value, note, state }: { label: string; value: string; note?: string; state?: string }) {
  return <div><dt>{label}</dt><dd className="num" data-tone={state}>{value}</dd>{note && <small>{note}</small>}</div>
}

/**
 * Benchmarks over the same dates. KOSPI/KOSDAQ: official KRX closes, or the Toss daily index bars where those do not cover
 * the period (both owner-only). S&P 500/NASDAQ: the US index history of the index pages. Each index succeeds or fails on
 * its own. Today's (KST) close is used only when KRX has published it.
 */
function useIndexReturns(live: boolean, start: string | null, end: string, retry: number) {
  const [state, setState] = useState<Record<string, IndexReturn | 'loading'>>({})
  useEffect(() => {
    if (!live || !start) return
    let active = true
    setState(Object.fromEntries(benchmarks.map(([id]) => [id, 'loading'])))
    for (const [id] of benchmarks) {
      loadBenchmark(id, start, end, retry)
        .then(value => { if (active) setState(current => ({ ...current, [id]: value })) })
    }
    return () => { active = false }
  }, [live, start, end, retry])
  return state
}

type Records = { key: string; rows?: ValuationRow[]; state: 'loading' | 'ready' | 'unavailable' | 'failed' }
/** The server's daily valuation records of the picked account. A server without the feature is not a failed read. */
function useValuations(userId: string, pick: Pick, live: boolean, retry: number) {
  const key = `${userId}:${pick}`
  const [state, setState] = useState<Records>({ key, state: 'loading' })
  useEffect(() => {
    if (!live) return
    let active = true
    setState({ key, state: 'loading' })
    const query = pick === 'real' || pick === 'paper' ? `kind=${pick}` : `kind=challenge&id=${encodeURIComponent(pick)}`
    getJson('/api/v1/performance/valuations?' + query)
      .then(value => { if (active) setState({ key, rows: parseValuationRows(value), state: 'ready' }) })
      .catch(error => {
        const status = typeof error === 'object' && error !== null && 'status' in error ? (error as { status: unknown }).status : undefined
        if (active) setState({ key, state: status === 404 || status === 503 ? 'unavailable' : 'failed' })
      })
    return () => { active = false }
  }, [key, pick, live, retry])
  return state.key === key ? state : { key, state: 'loading' as const }
}

/** KOSPI over exactly the recorded period, for the excess return. */
function useRecordedIndex(from: string | null | undefined, to: string | null | undefined) {
  const [state, setState] = useState<{ key: string; value: IndexReturn }>()
  const key = from && to ? `${from}:${to}` : null
  useEffect(() => {
    if (!from || !to) return
    let active = true
    loadBenchmark('kospi', from, to, 0).then(value => { if (active) setState({ key: `${from}:${to}`, value }) })
    return () => { active = false }
  }, [from, to])
  return state && state.key === key ? state.value : null
}

function PeriodRow({ label, value }: { label: string; value: PeriodResult | null }) {
  return <Row label={label} value={value ? financialPercent(value.returnPercent, true) : '데이터 축적 중'} state={value ? tone(value.returnPercent) : undefined}
    note={value ? `${won(value.pnl)} · ${value.from.slice(5)} → ${value.to.slice(5)}` : undefined} />
}

function PeriodResults({ records, onRetry }: { records: Records; onRetry: () => void }) {
  const stats = useMemo(() => records.rows ? valuationStats(records.rows) : null, [records.rows])
  const index = useRecordedIndex(stats?.cumulative?.from, stats?.cumulative?.to)
  const excess = stats?.cumulative && index && index.percent !== null ? stats.cumulative.returnPercent - index.percent : null
  return <>
    <h3 className="with-info">기간 성과<DataSourceInfo label="기간 성과 계산 기준">
      <p><strong>기록</strong> 평일마다 국내·미국 장 마감 후(다음 날 08:00 KST 이후) 서버가 평가합니다. 국내는 KRX 종가, 미국은 수집된 일 종가, 환율은 ECB 기준환율입니다.</p>
      <p><strong>수익률</strong> 기록 사이의 (평가액 변화 − 순입금) ÷ (이전 평가액 + 입금)을 이어 곱합니다. 충전·입금은 수익이 아닙니다. 실전 계좌는 매수를 입금, 매도를 출금으로 봅니다.</p>
      <p><strong>최대 낙폭</strong> 자금 유출입을 조정한 누적 성과의 고점 대비 최대 하락률입니다.</p>
      <p><strong>제한</strong> 기록 시작 이전은 계산하지 않고, 기록이 없는 날은 채우지 않습니다. 종가나 환율이 없는 날은 제외되어 실제 낙폭이 더 클 수 있습니다.</p>
    </DataSourceInfo></h3>
    {records.state === 'loading' ? <p className="state" role="status">일별 기록을 불러오는 중…</p>
      : records.state === 'unavailable' ? <p className="state" role="status">일별 평가 기록을 아직 사용할 수 없습니다.</p>
        : records.state === 'failed' || !stats ? <p className="data-message" data-state="error" role="alert">일별 평가 기록을 불러오지 못했습니다.
          <button type="button" className="button button-sm" onClick={onRetry}>다시 시도</button></p>
          : stats.days < 2 ? <p className="state" role="status">데이터 축적 중 · 완료된 평가 {stats.days}일{stats.incomplete ? ` · 평가 보류 ${stats.incomplete}일` : ''}</p>
            : <dl className="trade-preview scorecard-grid">
              <PeriodRow label="일간" value={stats.daily} />
              <PeriodRow label="주간" value={stats.weekly} />
              <PeriodRow label="월간" value={stats.monthly} />
              <PeriodRow label="누적" value={stats.cumulative} />
              <Row label="최대 낙폭(MDD)" value={stats.drawdown ? financialPercent(stats.drawdown.percent) : '데이터 축적 중'} state={stats.drawdown ? tone(stats.drawdown.percent) : undefined}
                note={stats.drawdown && stats.drawdown.percent < 0 ? `${stats.drawdown.peak.slice(5)} → ${stats.drawdown.trough.slice(5)}` : `완료된 평가 ${stats.days}일${stats.incomplete ? ` · 보류 ${stats.incomplete}일` : ''}`} />
              <Row label="KOSPI 대비 초과수익률" value={excess === null ? '—' : financialPercent(excess, true) + 'p'} state={tone(excess)}
                note={!index ? undefined : index.percent === null ? index.reason : `KOSPI ${financialPercent(index.percent, true)} · ${index.source ?? ''}`} />
            </dl>}
  </>
}

type Detail = { key: string; trades?: Challenge['trades']; failed?: boolean }
/** A finished challenge arrives as a summary; its trades are read when it is picked (and only then). A failed read is not "no trades". */
function useChallengeTrades(userId: string, target: Challenge | undefined, retry: number) {
  const [detail, setDetail] = useState<Detail>()
  const need = !!target && target.trades.length === 0 && target.tradeCount > 0
  const key = `${userId}:${target?.id}`
  useEffect(() => {
    if (!need || !target) return
    let active = true
    readChallengeDetail(userId, target.id).then(item => { if (active) setDetail({ key, trades: item.trades }) }, () => { if (active) setDetail({ key, failed: true }) })
    return () => { active = false }
  }, [userId, target?.id, need, key, retry])
  const own = detail?.key === key ? detail : undefined
  if (!target || !need) return { trades: target?.trades ?? [], state: 'ready' as const }
  return own?.trades ? { trades: own.trades, state: 'ready' as const } : { trades: [], state: own?.failed ? 'failed' as const : 'loading' as const }
}

export function Scorecard({ userId, live, usdKrw }: { userId: string; live: boolean; usdKrw: number | null }) {
  const portfolio = useSyncExternalStore(subscribePortfolio, portfolioView)
  const challenge = useSyncExternalStore(subscribeChallenge, challengeView)
  const [pick, setPick] = useState<Pick>('paper')
  const [retry, setRetry] = useState(0)
  useEffect(() => { void loadPortfolio(userId); void loadChallenge(userId) }, [userId])

  // Only what belongs to this member: a store still holding the previous member's data is treated as not loaded.
  const challengeData = challenge.userId === userId ? challenge.data : undefined
  const portfolioData = portfolio.userId === userId ? portfolio.data : undefined
  const challenges = useMemo(() => [...(challengeData?.current ? [challengeData.current] : []), ...(challengeData?.history ?? [])], [challengeData])
  const chosenChallenge = pick === 'real' || pick === 'paper' ? undefined : challenges.find(item => item.id === pick)
  const account = pick === 'real' || pick === 'paper' ? portfolioData?.[pick] : undefined
  const detail = useChallengeTrades(userId, chosenChallenge, retry)
  const transactions: Transaction[] = useMemo(() => chosenChallenge ? detail.trades : account?.transactions ?? [], [chosenChallenge, detail.trades, account])
  const ordered = !!chosenChallenge
  const finished = !!chosenChallenge && (chosenChallenge.status === 'completed' || chosenChallenge.status === 'abandoned')
  // A finished challenge is valued by what the server settled with, never by today's quotes or exchange rate.
  const live_ = usePortfolio({ transactions: finished ? [] : transactions, live, preview: false, ordered })
  const settledPrices = useMemo(() => {
    if (!finished) return live_.prices
    const out: Record<string, number | null> = {}
    for (const position of replayLedger(transactions, true).open) {
      out[position.key] = chosenChallenge?.result?.positions.find(item => item.market === position.market && item.symbol === position.symbol)?.price ?? null
    }
    return out
  }, [finished, live_.prices, transactions, chosenChallenge])
  const prices = settledPrices
  const fxRate = finished ? chosenChallenge?.result?.fx?.rate ?? null : usdKrw
  const ledger = useMemo(() => replayLedger(transactions, ordered), [transactions, ordered])
  const principal = chosenChallenge ? chosenChallenge.principal : account?.kind === 'paper' ? principalOf(account.cash) : null
  const result = useMemo(() => accountResult(ledger, prices, fxRate, principal !== null && principal > 0 ? { kind: 'principal', amount: principal } : { kind: 'bought' }), [ledger, prices, fxRate, principal])
  const krwStats = useMemo(() => tradeStats(ledger.closed, trade => trade.pnlKrw), [ledger])
  const split = useMemo(() => fxSplit(ledger.closed, ledger.open, prices, fxRate), [ledger, prices, fxRate])

  const first = transactions.map(trade => trade.date ?? '').filter(Boolean).sort()[0] ?? (chosenChallenge ? kstDay(chosenChallenge.startedAt) : null)
  const start = chosenChallenge ? kstDay(chosenChallenge.startedAt) : account?.kind === 'paper' ? (account.cash.map(entry => entry.date).concat(first ?? []).sort()[0] ?? null) : first
  // The valuation day is the last price day the settlement used, not the moment the server finished processing it (settledAt).
  const end = finished ? challengeValuationDay(chosenChallenge!) : kstDay(new Date().toISOString())
  const [indexRetry, setIndexRetry] = useState(0)
  const [recordRetry, setRecordRetry] = useState(0)
  const records = useValuations(userId, pick, live, recordRetry)
  const indexes = useIndexReturns(live, start, end, indexRetry)
  // A settled challenge has the server's own final figures; they are what the member sees as the result.
  const settled = finished && chosenChallenge?.returnPercent !== undefined
  const accountReturn = settled ? chosenChallenge!.returnPercent! : finished ? null : result.returnPercent
  const totalKrw = settled ? chosenChallenge!.pnl ?? null : finished ? null : result.totalKrw
  const returnBasis = chosenChallenge ? '참가 원금 대비' : account?.kind === 'paper' ? '충전금 합계 대비 (충전은 수익이 아님)' : '총 매수 원가 대비 (입금 기록이 없어 기간 가중이 아님)'

  const loading = pick === 'real' || pick === 'paper' ? !portfolioData && !portfolio.failed : (!challengeData && !challenge.failed) || detail.state === 'loading'
  const failed = pick === 'real' || pick === 'paper' ? portfolio.failed && !portfolioData : (challenge.failed && !challengeData) || detail.state === 'failed'
  const unknownChoice = !loading && !failed && !(pick === 'real' || pick === 'paper') && !chosenChallenge
  const markets = (['KR', 'US'] as const).map(market => ({ market, stats: tradeStats(ledger.closed.filter(trade => trade.market === market), trade => trade.pnl) }))
  const usdClosed = ledger.closed.filter(trade => trade.currency === 'USD')

  return <section className="portfolio scorecard" aria-label="투자 성적표">
    <div className="panel-heading"><h2>투자 성적표</h2></div>
    <label className="scorecard-pick">계좌<select value={pick} onChange={event => setPick(event.target.value)}>
      <option value="paper">내 모의 계좌</option><option value="real">실전 계좌</option>
      {challenges.map(item => <option key={item.id} value={item.id}>챌린지 · {kstText(item.startedAt).slice(0, 10)} 시작 · {item.weeks}주</option>)}</select></label>
    {loading && <LoadingSkeleton message="성적표를 계산하는 중…" />}
    {failed && <p className="data-message" data-state="error" role="alert">기록을 불러오지 못해 성적표를 만들 수 없습니다. 거래가 없다는 뜻이 아닙니다.
      <button type="button" className="button button-sm" onClick={() => { void loadPortfolio(userId, true); void loadChallenge(userId, true); setRetry(value => value + 1) }}>다시 불러오기</button></p>}
    {unknownChoice && <p className="state" role="status">선택한 챌린지를 찾을 수 없습니다. 다른 계좌를 선택해 주세요.</p>}
    {!loading && !failed && !unknownChoice && (ledger.applied === 0 ? <p className="state" role="status">아직 거래 기록이 없어 계산할 수 없습니다.</p> : <>
      {ledger.refused.length > 0 && <p className="data-message" data-state="info" role="status">계산에서 제외된 기록 {ledger.refused.length}건이 있습니다(중복·보유 초과 매도·형식 오류).</p>}
      <h3>계좌 성과</h3>
      <dl className="trade-preview scorecard-grid">
        <Row label="투자 수익률" value={accountReturn === null ? '—' : financialPercent(accountReturn, true)} state={tone(accountReturn)}
          note={`${returnBasis}${settled ? ' · 서버가 확정한 최종 결과' : ''}`} />
        <Row label="총 손익(원화)" value={won(totalKrw)} state={tone(totalKrw)} />
        <Row label="실현손익" value={won(result.realizedKrw)} state={tone(result.realizedKrw)} note="매도로 확정된 손익(수수료·세금 반영)" />
        <Row label="평가손익" value={settled ? '종료됨' : won(result.unrealizedKrw)} state={settled ? undefined : tone(result.unrealizedKrw)} note={settled ? '종료된 챌린지는 정산 때 확정한 가격으로 평가한 결과이며, 현재 시세로 바뀌지 않습니다' : '보유 종목 현재 시세 기준'} />
        <Row label="누적 거래 횟수" value={`${financialNumber(ledger.applied, 0)}회`} />
        <Row label="매도 완료 거래" value={`${financialNumber(krwStats.count + krwStats.excluded, 0)}건`} note={krwStats.excluded ? `원화 환산 불가 ${krwStats.excluded}건은 아래 통계에서 제외` : undefined} />
      </dl>
      {finished && !settled && <p className="data-message" data-state="info" role="status">정산이 아직 확정되지 않아 최종 수익률과 손익은 표시하지 않습니다. 현재 시세로 대신 계산하지 않습니다.</p>}
      {!finished && result.gaps.map(gap => <p key={gap} className="data-message" data-state="info" role="status">{gap}</p>)}

      {live && <PeriodResults records={records} onRetry={() => setRecordRetry(value => value + 1)} />}

      <h3>매도 완료 거래 통계 <small>(원화 환산 기준)</small></h3>
      {krwStats.count === 0 ? <p className="state" role="status">매도로 마무리된 거래가 아직 없어 승률·손익비를 계산할 수 없습니다.</p> : <dl className="trade-preview scorecard-grid">
        <Row label="승률" value={financialPercent(krwStats.winRate)} note={`${krwStats.wins}승 ${krwStats.losses}패${krwStats.flat ? ` ${krwStats.flat}무` : ''} · 매도 거래 기준`} />
        <Row label="평균 수익" value={won(krwStats.averageWin)} state="up" />
        <Row label="평균 손실" value={won(krwStats.averageLoss)} state="down" />
        <Row label="손익비" value={krwStats.payoffRatio === null ? '—' : financialNumber(krwStats.payoffRatio, 2)} note={krwStats.payoffRatio === null ? '수익·손실 거래가 모두 있어야 계산됩니다' : '평균 수익 ÷ 평균 손실'} />
        <Row label="Profit Factor" value={krwStats.profitFactor === null ? '—' : financialNumber(krwStats.profitFactor, 2)} note={krwStats.profitFactor === null ? '수익·손실 거래가 모두 있어야 계산됩니다' : '총 수익 ÷ 총 손실'} />
        <div className="wide"><dt>최대 수익 거래</dt><dd>{tradeText(krwStats.best)}</dd></div>
        <div className="wide"><dt>최대 손실 거래</dt><dd>{tradeText(krwStats.worst)}</dd></div>
      </dl>}

      <RealizedPerformance key={pick} transactions={transactions} ledger={ledger} />

      <h3>국내·미국</h3>
      <table className="scorecard-table"><thead><tr><th>시장</th><th>매도 거래</th><th>승률</th><th>실현손익(현지 통화)</th></tr></thead>
        <tbody>{markets.map(({ market, stats }) => <tr key={market}><td>{market === 'KR' ? '국내' : '미국'}</td><td className="num">{stats.count}건</td>
          <td className="num">{stats.winRate === null ? '—' : financialPercent(stats.winRate)}</td>
          <td className="num" data-tone={tone(stats.realized)}>{stats.count ? formatMoney(stats.realized, market === 'KR' ? 'KRW' : 'USD', true) : '—'}</td></tr>)}</tbody></table>

      {(usdClosed.length > 0 || ledger.open.some(position => position.currency === 'USD')) && <>
        <h3>미국 주식 손익과 환차손익</h3>
        {split.positions === 0 ? <p className="state" role="status">거래 당시 환율 또는 현재 환율·시세가 없어 분리할 수 없습니다.</p> : <dl className="trade-preview scorecard-grid">
          <Row label="주식 손익(원화)" value={won(split.stockKrw)} state={tone(split.stockKrw)} note="현지 통화 손익 × 취득 환율" />
          <Row label="환차손익(원화)" value={won(split.fxKrw)} state={tone(split.fxKrw)} note="평가·매도 환율 − 취득 환율" />
          <Row label="미국 주식 원화 손익 합계" value={won(split.totalKrw)} state={tone(split.totalKrw)} note="주식 손익 + 환차손익 (검증: 두 값의 합과 같음)" />
          <Row label={finished ? '정산 환율' : '현재 환율'} value={fxRate ? `${financialNumber(fxRate, 2)}원/USD` : '—'} />
        </dl>}
        {split.unknown > 0 && <p className="data-message" data-state="info" role="status">환율 기록이나 현재 시세가 없는 {split.unknown}건은 제외했습니다. 현재 환율로 대체하지 않습니다.</p>}
      </>}

      <h3 className="with-info">벤치마크 비교<DataSourceInfo label="벤치마크 데이터 출처">
        <p><strong>KOSPI·KOSDAQ</strong> 한국거래소 통계정보(KRX 확정 종가)를 우선 사용하고, 저장된 이력이 기간을 포함하지 못하면 토스증권 지수 일봉으로 계산합니다. 두 출처를 섞지 않습니다. 관리자 계정 전용입니다.</p>
        <p><strong>S&P 500·NASDAQ</strong> Yahoo Finance via yfinance 일봉 종가 · 달러 지수, 환율 미적용 · 최대 550거래일</p>
        <p><strong>계산 기준</strong> 시작일·종료일 당일 또는 그 이전 마지막 거래일 종가의 가격 수익률입니다. 오늘(KST) 종가는 KRX 확정값이 있을 때만 씁니다.</p>
        <p><strong>초과수익률</strong> 내 수익률(원화) − 지수 수익률(%p). 원화 지수(KOSPI·KOSDAQ)에만 계산하며, 수익률이 확정되지 않았거나 지수를 확인하지 못하면 표시하지 않습니다.</p>
      </DataSourceInfo></h3>
      {!start ? null : <p className="price-note">기간 {start} ~ {end}{finished ? '' : ' (오늘 기준)'}{chosenChallenge ? '' : ' · 계좌 수익률은 거래·충전 시점이 달라 단순 비교 참고용'}</p>}
      <table className="scorecard-table"><thead><tr><th>지수</th><th>지수 수익률</th><th>내 수익률 대비</th></tr></thead><tbody>
        {benchmarks.map(([id, name, basis]) => {
          const value = indexes[id]
          const known = value && value !== 'loading' && value.percent !== null ? value : null
          // A dollar index and a won account are different currencies: no excess return is made from them.
          const sameCurrency = id === 'kospi' || id === 'kosdaq'
          const excess = sameCurrency && known && accountReturn !== null ? accountReturn - known.percent! : null
          return <tr key={id}><td>{name}<small>{basis}</small></td>
            <td className="num">{!value || value === 'loading' ? (live ? '조회 중' : '—') : known ? financialPercent(known.percent, true) : value.percent === null ? issueLabels[value.issue] : '미확인'}
              {value && value !== 'loading' && (value.percent === null ? <small>{value.reason}</small> : <small>{value.from.date} → {value.to.date}{value.source ? ` · ${value.source}` : ''}</small>)}</td>
            <td className="num" data-tone={tone(excess)}>{excess === null ? '—' : `${financialPercent(excess, true)}p`}{!sameCurrency && <small>통화가 달라 초과수익률 미계산</small>}</td></tr>
        })}</tbody></table>
      {Object.values(indexes).some(value => value !== 'loading' && value.percent === null && (value.issue === 'error' || value.issue === 'rate-limited'))
        && <p className="member-actions"><button type="button" className="button button-sm" onClick={() => setIndexRetry(value => value + 1)}>실패한 지수 다시 조회</button></p>}
    </>)}
  </section>
}
