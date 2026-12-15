import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { loadPortfolio, portfolioView, principalOf, subscribePortfolio } from '../services/portfolioApi'
import { challengeView, loadChallenge, subscribeChallenge } from '../services/challengeApi'
import { financeService } from '../services/financeService'
import { accountResult, fxSplit, indexReturn, replayLedger, tradeStats, type ClosedTrade, type IndexReturn } from '../services/performance'
import { usePortfolio } from '../storage/usePortfolio'
import { kstText } from '../services/challenge'
import { LoadingSkeleton } from './LoadingSkeleton'
import { financialNumber, financialPercent } from '../services/financialNumbers'
import { formatMoney } from '../services/money'
import type { Transaction } from '../services/portfolio'

type Pick = 'real' | 'paper' | string // a challenge id
const benchmarks = [['kospi', 'KOSPI', '지수 포인트(원화 지수)'], ['kosdaq', 'KOSDAQ', '지수 포인트(원화 지수)'], ['spx', 'S&P 500', '달러 지수, 환율 미적용'], ['nasdaq', 'NASDAQ', '달러 지수, 환율 미적용']] as const
const won = (value: number | null, signed = true) => value === null ? '—' : formatMoney(value, 'KRW', signed)
const tone = (value: number | null) => !value ? 'flat' : value > 0 ? 'up' : 'down'
const kstDay = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10)
const tradeText = (trade: ClosedTrade | null) => trade ? `${trade.name ?? trade.symbol} · ${trade.date} · ${formatMoney(trade.pnl, trade.currency, true)}` : '해당 거래 없음'

function Row({ label, value, note, state }: { label: string; value: string; note?: string; state?: string }) {
  return <div><dt>{label}</dt><dd className="num" data-tone={state}>{value}</dd>{note && <small>{note}</small>}</div>
}

/** Benchmarks over the same dates, from the index history the site already serves. Anything it cannot cover is shown as unconfirmed. */
function useIndexReturns(live: boolean, start: string | null, end: string) {
  const [state, setState] = useState<Record<string, IndexReturn | 'loading'>>({})
  useEffect(() => {
    if (!live || !start) return
    let active = true
    setState(Object.fromEntries(benchmarks.map(([id]) => [id, 'loading'])))
    for (const [id] of benchmarks) {
      financeService.getPriceHistory(id, '1Y').then(points => points, () => [])
        .then(points => { if (active) setState(current => ({ ...current, [id]: indexReturn(points, start, end) })) })
    }
    return () => { active = false }
  }, [live, start, end])
  return state
}

export function Scorecard({ userId, live, usdKrw }: { userId: string; live: boolean; usdKrw: number | null }) {
  const portfolio = useSyncExternalStore(subscribePortfolio, portfolioView)
  const challenge = useSyncExternalStore(subscribeChallenge, challengeView)
  const [pick, setPick] = useState<Pick>('paper')
  useEffect(() => { void loadPortfolio(userId); void loadChallenge(userId) }, [userId])

  const challenges = useMemo(() => [...(challenge.data?.current ? [challenge.data.current] : []), ...(challenge.data?.history ?? [])], [challenge.data])
  const chosenChallenge = pick === 'real' || pick === 'paper' ? undefined : challenges.find(item => item.id === pick)
  const account = pick === 'real' || pick === 'paper' ? portfolio.data?.[pick] : undefined
  const transactions: Transaction[] = useMemo(() => chosenChallenge?.trades ?? account?.transactions ?? [], [chosenChallenge, account])
  const ordered = !!chosenChallenge
  const { prices } = usePortfolio({ transactions, live, preview: false, ordered })
  const ledger = useMemo(() => replayLedger(transactions, ordered), [transactions, ordered])
  const principal = chosenChallenge ? chosenChallenge.principal : account?.kind === 'paper' ? principalOf(account.cash) : null
  const result = useMemo(() => accountResult(ledger, prices, usdKrw, principal !== null && principal > 0 ? { kind: 'principal', amount: principal } : { kind: 'bought' }), [ledger, prices, usdKrw, principal])
  const krwStats = useMemo(() => tradeStats(ledger.closed, trade => trade.pnlKrw), [ledger])
  const split = useMemo(() => fxSplit(ledger.closed, ledger.open, prices, usdKrw), [ledger, prices, usdKrw])

  const first = transactions.map(trade => trade.date ?? '').filter(Boolean).sort()[0] ?? (chosenChallenge ? kstDay(chosenChallenge.startedAt) : null)
  const start = chosenChallenge ? kstDay(chosenChallenge.startedAt) : account?.kind === 'paper' ? (account.cash.map(entry => entry.date).concat(first ?? []).sort()[0] ?? null) : first
  const finished = chosenChallenge && chosenChallenge.status !== 'active'
  const endIso = chosenChallenge ? (chosenChallenge.settledAt ?? chosenChallenge.abandonedAt ?? chosenChallenge.endsAt) : null
  const end = endIso && finished ? kstDay(endIso) : kstDay(new Date().toISOString())
  const indexes = useIndexReturns(live, start, end)
  // A settled challenge has the server's own final figures; they are what the member sees as the result.
  const settled = finished && chosenChallenge?.returnPercent !== undefined
  const accountReturn = settled ? chosenChallenge!.returnPercent! : result.returnPercent
  const returnBasis = chosenChallenge ? '참가 원금 대비' : account?.kind === 'paper' ? '충전금 합계 대비 (충전은 수익이 아님)' : '총 매수 원가 대비 (입금 기록이 없어 기간 가중이 아님)'

  const loading = portfolio.loading && !portfolio.data || challenge.loading && !challenge.data
  const failed = pick === 'real' || pick === 'paper' ? portfolio.failed && !portfolio.data : challenge.failed && !challenge.data
  const markets = (['KR', 'US'] as const).map(market => ({ market, stats: tradeStats(ledger.closed.filter(trade => trade.market === market), trade => trade.pnl) }))
  const usdClosed = ledger.closed.filter(trade => trade.currency === 'USD')

  return <section className="portfolio scorecard" aria-label="투자 성적표">
    <div className="panel-heading"><h2>투자 성적표</h2></div>
    <p className="price-note">계좌별로 따로 계산합니다. 실전·모의·챌린지를 합산하지 않으며, 기록으로 확인되는 값만 표시합니다.</p>
    <label className="scorecard-pick">계좌<select value={pick} onChange={event => setPick(event.target.value)}>
      <option value="paper">내 모의 계좌</option><option value="real">실전 계좌</option>
      {challenges.map(item => <option key={item.id} value={item.id}>챌린지 · {kstText(item.startedAt).slice(0, 10)} 시작 · {item.weeks}주</option>)}</select></label>
    {loading && <LoadingSkeleton message="성적표를 계산하는 중…" />}
    {failed && <p className="data-message" data-state="error" role="alert">기록을 불러오지 못해 성적표를 만들 수 없습니다.</p>}
    {!loading && !failed && (ledger.applied === 0 ? <p className="state" role="status">아직 거래 기록이 없어 계산할 수 없습니다.</p> : <>
      {ledger.refused.length > 0 && <p className="data-message" data-state="info" role="status">계산에서 제외된 기록 {ledger.refused.length}건이 있습니다(중복·보유 초과 매도·형식 오류).</p>}
      <h3>계좌 성과</h3>
      <dl className="trade-preview scorecard-grid">
        <Row label="투자 수익률" value={accountReturn === null ? '—' : financialPercent(accountReturn, true)} state={tone(accountReturn)}
          note={`${returnBasis}${settled ? ' · 서버가 확정한 최종 결과' : ''}`} />
        <Row label="총 손익(원화)" value={won(settled ? chosenChallenge!.pnl ?? null : result.totalKrw)} state={tone(settled ? chosenChallenge!.pnl ?? null : result.totalKrw)} />
        <Row label="실현손익" value={won(result.realizedKrw)} state={tone(result.realizedKrw)} note="매도로 확정된 손익(수수료·세금 반영)" />
        <Row label="평가손익" value={settled ? '종료됨' : won(result.unrealizedKrw)} state={settled ? undefined : tone(result.unrealizedKrw)} note={settled ? '종료된 챌린지는 보유 종목을 마감 가격으로 평가해 확정합니다' : '보유 종목 현재 시세 기준'} />
        <Row label="누적 거래 횟수" value={`${financialNumber(ledger.applied, 0)}회`} />
        <Row label="매도 완료 거래" value={`${financialNumber(krwStats.count + krwStats.excluded, 0)}건`} note={krwStats.excluded ? `원화 환산 불가 ${krwStats.excluded}건은 아래 통계에서 제외` : undefined} />
      </dl>
      {result.gaps.map(gap => <p key={gap} className="data-message" data-state="info" role="status">{gap}</p>)}

      <h3>매도 완료 거래 통계 <small>(원화 환산 기준)</small></h3>
      {krwStats.count === 0 ? <p className="state" role="status">매도로 마무리된 거래가 아직 없어 승률·손익비를 계산할 수 없습니다.</p> : <dl className="trade-preview scorecard-grid">
        <Row label="승률" value={financialPercent(krwStats.winRate)} note={`${krwStats.wins}승 ${krwStats.losses}패${krwStats.flat ? ` ${krwStats.flat}무` : ''} · 매도 거래 기준`} />
        <Row label="평균 수익" value={won(krwStats.averageWin)} state="up" />
        <Row label="평균 손실" value={won(krwStats.averageLoss)} state="down" />
        <Row label="손익비" value={krwStats.payoffRatio === null ? '—' : financialNumber(krwStats.payoffRatio, 2)} note={krwStats.payoffRatio === null ? '수익·손실 거래가 모두 있어야 계산됩니다' : '평균 수익 ÷ 평균 손실'} />
        <Row label="Profit Factor" value={krwStats.profitFactor === null ? '—' : financialNumber(krwStats.profitFactor, 2)} note={krwStats.profitFactor === null ? '수익·손실 거래가 모두 있어야 계산됩니다' : '총 수익 ÷ 총 손실'} />
        <Row label="최대 낙폭(MDD)" value="미확인" note="일별 자산 평가 기록이 서버에 저장되어 있지 않아 계산하지 않습니다" />
        <div className="wide"><dt>최대 수익 거래</dt><dd>{tradeText(krwStats.best)}</dd></div>
        <div className="wide"><dt>최대 손실 거래</dt><dd>{tradeText(krwStats.worst)}</dd></div>
      </dl>}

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
          <Row label="현재 환율" value={usdKrw ? `${financialNumber(usdKrw, 2)}원/USD` : '—'} />
        </dl>}
        {split.unknown > 0 && <p className="data-message" data-state="info" role="status">환율 기록이나 현재 시세가 없는 {split.unknown}건은 제외했습니다. 현재 환율로 대체하지 않습니다.</p>}
      </>}

      <h3>벤치마크 비교</h3>
      {!start ? null : <p className="price-note">기간 {start} ~ {end}{finished ? '' : ' (오늘 기준)'} · 지수는 이 기간의 종가 기준 가격 수익률입니다. {chosenChallenge ? '' : '계좌 수익률은 거래·충전 시점이 달라 단순 비교 참고용입니다. '}지수 이력은 최근 1년까지 제공됩니다.</p>}
      <table className="scorecard-table"><thead><tr><th>지수</th><th>지수 수익률</th><th>내 수익률 대비</th></tr></thead><tbody>
        {benchmarks.map(([id, name, basis]) => {
          const value = indexes[id]
          const known = value && value !== 'loading' && value.percent !== null ? value : null
          const excess = known && accountReturn !== null ? accountReturn - known.percent! : null
          return <tr key={id}><td>{name}<small>{basis}</small></td>
            <td className="num">{!value || value === 'loading' ? (live ? '조회 중' : '—') : known ? financialPercent(known.percent, true) : '미확인'}
              {value && value !== 'loading' && value.percent === null && <small>{value.reason}</small>}</td>
            <td className="num" data-tone={tone(excess)}>{excess === null ? '—' : `${financialPercent(excess, true)}p`}</td></tr>
        })}</tbody></table>
      <p className="price-note">초과수익률 = 내 수익률 − 지수 수익률(%p). 수익률이 확정되지 않았거나 지수를 확인하지 못하면 표시하지 않습니다.</p>
    </>)}
  </section>
}
