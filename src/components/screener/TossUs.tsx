import { useEffect, useState } from 'react'
import { parseDiscovery, type DiscoveryResult } from '../../services/discovery'
import { parseOverview, watchQuery, type ScreenOverview } from '../../services/screener'
import { createRequestCache } from '../../services/requestCache'
import { usePublicData } from '../../services/usePublicData'
import { tossIncompleteText, tossRunText, type TossRun } from '../../services/tossDiscovery'
import { categories } from '../../services/screener'
import { LoadingSkeleton } from '../LoadingSkeleton'
import { Result } from './Discovery'
import { Category, States } from './Screener'
import type { MarketSymbol } from '../../types/marketSymbol'

const base = '/api/v1/toss/us'
// Own caches, apart from the member screens'. Both are emptied on sign-out and account switch.
const discoveryCache = createRequestCache<DiscoveryResult & { run: TossRun }>(2, 10_000)
const overviewCache = createRequestCache<ScreenOverview & { run: TossRun }>(2, 10_000)
const parseTossDiscovery = (value: unknown) => parseDiscovery(value) as DiscoveryResult & { run: TossRun }
const parseTossOverview = (value: unknown) => parseOverview(value) as ScreenOverview & { run: TossRun }
const markets = ['US'] as const

/** Read again every 15 seconds while the server is working through the batch, otherwise every five minutes. */
function useTick(fast: boolean) {
  const every = fast ? 15_000 : 300_000
  const [tick, setTick] = useState(0)
  useEffect(() => { const timer = setInterval(() => setTick(value => value + 1), every); return () => clearInterval(timer) }, [every])
  return tick
}

function Meta({ run, date, universe, analyzed }: { run: TossRun; date?: string | null; universe?: number; analyzed?: number }) {
  return <div className="screen-meta heatmap-meta" role="status">
    {date && <p>기준 거래일 <b>{date}</b> · 분석 대상 {universe?.toLocaleString('ko-KR')}종목 · 분석 완료 {analyzed?.toLocaleString('ko-KR')}종목</p>}
    <p>{tossRunText(run, date ?? null)}</p>
  </div>
}

function TossDiscovery() {
  const [fast, setFast] = useState(true)
  const result = usePublicData(base + '/discovery', useTick(fast), parseTossDiscovery, 30_000, true, discoveryCache)
  const running = result?.data?.run.running
  if (running !== undefined && running !== fast) setFast(running)
  if (!result) return <LoadingSkeleton message="발굴 결과를 불러오는 중입니다." shape="rows" />
  if (!result.data) return <p className="panel state" role="status">토스 발굴 결과를 불러오지 못했습니다. 발굴 종목이 0개라는 뜻이 아닙니다.</p>
  const data = result.data.markets.US
  return <>
    <Meta run={result.data.run} date={data.tradingDate} universe={data.universe} analyzed={data.analyzed} />
    {data.rows ? <Result market="US" data={data} scope="토스 거래대금 상위와 수집 중인 미국 종목 중 주식·ADR (미국 전체 시장이 아님)" />
      : <p className="panel state" role="status">{data.status === 'preparing' ? '첫 분석을 진행하고 있습니다. 끝나면 이 화면에 표시됩니다.' : '표시할 토스 발굴 결과가 없습니다. 발굴 종목이 0개라는 뜻이 아닙니다.'}</p>}
  </>
}

function TossSignals({ watchlist }: { watchlist: readonly MarketSymbol[] }) {
  const [fast, setFast] = useState(true)
  const [view, setView] = useState<'signal' | 'state'>('signal')
  const result = usePublicData(base + '/screener' + watchQuery(watchlist), useTick(fast), parseTossOverview, 30_000, true, overviewCache)
  const running = result?.data?.run.running
  if (running !== undefined && running !== fast) setFast(running)
  if (!result) return <LoadingSkeleton message="신호를 불러오는 중입니다." shape="rows" />
  const data = result.data
  if (!data) return <p className="panel state" role="status">토스 신호를 불러오지 못했습니다. 조건 충족 0건이 아닙니다.</p>
  const meta = data.markets.US
  return <>
    <Meta run={data.run} date={meta.tradingDate} universe={meta.universe} analyzed={meta.analyzed} />
    {meta.tradingDate && !data.run.running && tossIncompleteText(meta) && <p className="data-message" data-state="info" role="status">{tossIncompleteText(meta)}</p>}
    {!meta.tradingDate ? <p className="panel state" role="status">{data.run.running ? '첫 분석을 진행하고 있습니다. 끝나면 이 화면에 표시됩니다.' : '표시할 토스 신호 결과가 없습니다. 조건 충족 0건이 아닙니다.'}</p> : <>
      <div className="screen-toolbar"><div className="segmented segmented-sm" role="group" aria-label="보기 방식">
        {([['signal', '신호별'], ['state', '상태별']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>)}
      </div></div>
      {view === 'state' ? <States data={data} markets={[...markets]} base={base + '/screener'} />
        : categories.filter(category => category.id !== 'flow').map(category => <Category key={category.id} id={category.id} name={category.name} data={data} markets={[...markets]} base={base + '/screener'} />)}
    </>}
  </>
}

/** Owner-only tab. The server checks the role on every request; other accounts are never shown this. */
export function TossUs({ watchlist }: { watchlist: readonly MarketSymbol[] }) {
  const [view, setView] = useState<'discovery' | 'signals'>('discovery')
  return <>
    <div className="screen-toolbar"><div className="segmented segmented-sm" role="group" aria-label="토스 분석 종류">
      {([['discovery', '자동발굴'], ['signals', '투자 신호']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>)}
    </div></div>
    {view === 'discovery' ? <TossDiscovery /> : <TossSignals watchlist={watchlist} />}
  </>
}
