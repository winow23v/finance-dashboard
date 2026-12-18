import { QuoteStatus } from '../ui/QuoteStatus'
import { lazy, Suspense, useContext, useEffect, useState } from 'react'
import { BookOpen } from 'lucide-react'
import { categories, interleave, loadPrefs, marketFilters, marketName, savePrefs, selectedMarkets, signals, stateNames, useScreenList, useScreenOverview,
  signalAge, type MarketMeta, type ScreenMarket, type ScreenOverview, type ScreenPrefs, type ScreenRow, type SignalState } from '../../services/screener'
import { listPreviewSize } from '../ui/ProgressiveList'
import { LoadingSkeleton } from '../LoadingSkeleton'
import { WatchContext } from '../watch/WatchStar'
import { ScreenerRow } from './ScreenerRow'
import { SignalGuide } from './SignalGuide'
import { Discovery } from './Discovery'
import { Backtest } from './Backtest'
const TossUs = lazy(() => import('./TossUs').then(module => ({ default: module.TossUs })))
import { followEntry, readEntry, rememberEntry } from '../../services/routes'

const screenTabs = ['signals', 'discovery', 'backtest'] as const
const sharedBase = '/api/v1/screener'

// What a category chip counts as meeting its rule; approaching and lost rows are left to the state view.
const metStates: readonly SignalState[] = ['confirmed', 'held']

function MarketNote({ market, meta }: { market: ScreenMarket; meta: MarketMeta }) {
  const name = marketName[market]
  if (meta.status === 'unsupported') return <p>{name}: 지원하지 않습니다.</p>
  if (meta.status === 'failed') return <p data-state="error">{name}: 계산에 실패했습니다. 조건 충족 0건이 아닙니다.</p>
  if (!meta.tradingDate) return <p>{name}: 수집된 일봉이 없습니다.</p>
  const left = [meta.insufficient && `이력 부족 ${meta.insufficient}`, meta.suspended && `거래정지·무거래 ${meta.suspended}`, meta.delayed && `수집 지연 ${meta.delayed}`,
    meta.basisBreak && `가격 기준 단절 ${meta.basisBreak}`, meta.failed && `읽기 실패 ${meta.failed}`].filter(Boolean).join(' · ')
  return <p>{name} 기준 거래일 <b>{meta.tradingDate}</b> · 분석 {meta.analyzed?.toLocaleString('ko-KR')}/{meta.universe?.toLocaleString('ko-KR')}종목{left && ` (${left})`}
    {meta.status === 'stale' && ' · 최신 수집·계산을 확인하지 못한 이전 결과입니다'}
    {meta.index ? ` · 기준 지수 ${meta.index}` : ' · 지수 대비 신호 미지원'}</p>
}

/** All rows of one signal or state, read only when the reader asks for them. */
function FullList({ path, markets, showAll, states, expected }: { path: string; markets: ScreenMarket[]; showAll: boolean; states?: readonly SignalState[]; expected?: number }) {
  const result = useScreenList(path)
  const [limit, setLimit] = useState(showAll ? 100 : listPreviewSize)
  if (!result) return <LoadingSkeleton message="신호 목록을 불러오는 중입니다." shape="rows" />
  if (!result.data) return <p className="state" role="status">신호 목록을 불러오지 못했습니다.</p>
  const items = interleave(markets.map(market => result.data!.items.filter(row => row.m === market && (!states || states.includes(row.st)))))
  const total = expected ?? markets.reduce((sum, market) => sum + (result.data!.total[market] ?? 0), 0)
  if (!items.length) return <p className="state" role="status">조건을 충족한 종목이 없습니다.</p>
  const list = (rows: ScreenRow[]) => <ul className="screen-list">{rows.map(row => <ScreenerRow key={row.m + row.s + row.sig} row={row} />)}</ul>
  const visible = items.slice(0, limit)
  // 확인 holds both today's confirmations and one-day events from earlier bars: they are listed apart.
  const parts = [['신규 확인', visible.filter(row => signalAge(row) === 'fresh')], ['유지·관찰', visible.filter(row => ['held', 'approach'].includes(signalAge(row)))],
    ['과거 신호', visible.filter(row => signalAge(row) === 'past')]] as const
  return <>
    {parts.map(([title, rows]) => rows.length > 0 && <section key={title} className="screen-part"><h3 className="screen-part-title">{title}</h3>{list(rows)}</section>)}
    {items.length > limit && <button type="button" className="button button-sm" onClick={() => setLimit(value => value + 100)}>나머지 {items.length - limit}개 보기</button>}
    {total > items.length && <p className="heatmap-meta">전체 {total.toLocaleString('ko-KR')}건 중 시장별 거래대금·상태 순 상위를 표시합니다.</p>}
  </>
}

export function Category({ id, name, data, markets, base = sharedBase }: { id: string; name: string; data: ScreenOverview; markets: ScreenMarket[]; base?: string }) {
  const list = signals.filter(signal => signal.category === id)
  const count = (signal: string) => markets.reduce((sum, market) => sum + (data.counts[signal]?.[market] ? data.counts[signal][market].confirmed + data.counts[signal][market].held : 0), 0)
  const [picked, setPicked] = useState<string>()
  const [all, setAll] = useState(false)
  const active = picked ?? list.find(signal => count(signal.id) > 0)?.id ?? list[0].id
  const met = (row: ScreenRow) => metStates.includes(row.st)
  const rows = interleave(markets.map(market => (data.top[active]?.[market] ?? []).filter(met)))
  // Stocks the rule could not decide are never reported as "no match".
  const sumOf = (read: (meta: MarketMeta) => number | undefined) => markets.reduce((sum, market) => sum + (read(data.markets[market]) ?? 0), 0)
  const analyzed = sumOf(meta => meta.analyzed)
  const unjudged = (signal: string) => sumOf(meta => meta.undetermined?.[signal])
  const nothing = !analyzed || unjudged(active) >= analyzed
  return <section className="panel screen-category" aria-label={name}>
    <div className="panel-heading"><h2>{name}</h2></div>
    <div className="screen-chips" role="group" aria-label={name + ' 신호'}>
      {list.map(signal => <button key={signal.id} type="button" className="chip" aria-pressed={active === signal.id}
        onClick={() => { setPicked(signal.id); setAll(false) }}>{signal.name} <b>{analyzed && unjudged(signal.id) >= analyzed ? '—' : count(signal.id)}</b></button>)}
    </div>
    {all ? <FullList key={active} path={base + '/signals/' + active} markets={markets} showAll states={metStates} expected={count(active)} />
        : !count(active) ? <p className="state" role="status">{nothing ? '판정에 필요한 데이터가 없어 판정하지 못했습니다(조건 충족 0건이 아닙니다).'
          : '조건을 충족한 종목이 없습니다.' + (unjudged(active) ? ` 데이터가 부족한 ${unjudged(active).toLocaleString('ko-KR')}종목은 미판정입니다.` : '')}</p>
          : <ul className="screen-list">{rows.slice(0, listPreviewSize).map(row => <ScreenerRow key={row.m + row.s} row={row} />)}</ul>}
    {(all || count(active) > Math.min(rows.length, listPreviewSize)) && <button type="button" className="button button-sm" aria-expanded={all} onClick={() => setAll(!all)}>{all ? '접기' : `나머지 ${count(active) - Math.min(rows.length, listPreviewSize)}개 보기`}</button>}
  </section>
}

export function States({ data, markets, base = sharedBase }: { data: ScreenOverview; markets: ScreenMarket[]; base?: string }) {
  const [state, setState] = useState<SignalState>('confirmed')
  const count = (key: SignalState) => signals.reduce((sum, signal) => sum + markets.reduce((part, market) => part + (data.counts[signal.id]?.[market]?.[key] ?? 0), 0), 0)
  return <section className="panel screen-category" aria-label="상태별 신호">
    <div className="screen-chips" role="group" aria-label="신호 상태">
      {(Object.keys(stateNames) as SignalState[]).map(key => <button key={key} type="button" className="chip" aria-pressed={state === key} onClick={() => setState(key)}>{stateNames[key]} <b>{count(key)}</b></button>)}
    </div>
    <FullList key={state} path={base + '/states/' + state} markets={markets} showAll />
  </section>
}

export function Screener({ live, signedIn, owner = false }: { live: boolean; signedIn: boolean; owner?: boolean }) {
  const watch = useContext(WatchContext)
  // Not remembered in the address or in saved preferences: only the owner has this tab.
  const [toss, setToss] = useState(false)
  // A tab named in the address wins over the remembered one, before the first render can request the other tab's data.
  const [prefs, setPrefs] = useState<ScreenPrefs>(() => { const saved = loadPrefs(); return { ...saved, tab: readEntry('view', screenTabs) ?? saved.tab } })
  useEffect(() => followEntry('view', screenTabs, tab => setPrefs(previous => previous.tab === tab ? previous : { ...previous, tab })), [])
  const [guide, setGuide] = useState(false)
  useEffect(() => { savePrefs(prefs) }, [prefs])
  useEffect(() => { rememberEntry('view', prefs.tab) }, [prefs.tab])
  const result = useScreenOverview(live && signedIn && prefs.tab === 'signals' && !(owner && toss), watch?.selected ?? [])
  const markets = selectedMarkets(prefs.market)
  const data = result?.data
  const total = data && markets.reduce((sum, market) => ({ symbols: sum.symbols + data.summary[market].symbols, hits: sum.hits + data.summary[market].hits }), { symbols: 0, hits: 0 })
  const tabs = <div className="segmented account-switch" role="group" aria-label="스크리너 종류">
    {([['signals', '투자 신호'], ['discovery', '자동발굴'], ['backtest', '백테스팅']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={!(owner && toss) && prefs.tab === id} onClick={() => { setToss(false); setPrefs({ ...prefs, tab: id }) }}>{label}</button>)}
    {owner && <button type="button" aria-pressed={toss} onClick={() => setToss(true)}>미국 · 토스</button>}
  </div>
  if (owner && toss) return <div className="screener">{tabs}<Suspense fallback={<LoadingSkeleton message="화면을 불러오는 중입니다." shape="rows" />}><TossUs watchlist={watch?.selected ?? []} /></Suspense></div>
  if (prefs.tab === 'backtest') return <div className="screener">{tabs}<Backtest live={live} signedIn={signedIn} /></div>
  if (prefs.tab === 'discovery') return <div className="screener">{tabs}<Discovery live={live} signedIn={signedIn} owner={owner} initial={prefs.market === 'US' ? 'US' : 'KR'} /></div>
  return <div className="screener">
    {tabs}
    <div className="screen-toolbar">
      <div className="segmented segmented-sm" role="group" aria-label="시장 필터">
        {marketFilters.map(([id, label]) => <button key={id} type="button" aria-pressed={prefs.market === id} onClick={() => setPrefs({ ...prefs, market: id })}>{label}</button>)}
      </div>
      <div className="segmented segmented-sm" role="group" aria-label="보기 방식">
        {([['signal', '신호별'], ['state', '상태별']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={prefs.view === id} onClick={() => setPrefs({ ...prefs, view: id })}>{label}</button>)}
      </div>
      <button type="button" className="button button-sm" onClick={() => setGuide(true)}><BookOpen size={15} aria-hidden="true" /> 가이드 보기</button>
    </div>
    {!live ? <p className="panel state" role="status">신호 스크리너는 실제 시세가 연결된 환경에서 제공합니다.</p>
      : !signedIn ? <p className="panel state" role="status">신호 스크리너는 승인된 회원에게 제공합니다. 로그인해 주세요.</p>
        : !result ? <LoadingSkeleton message="신호를 불러오는 중입니다." shape="rows" />
          : !data ? <p className="panel state" role="status">신호 데이터를 불러오지 못했습니다. 서버에 스크리너가 아직 배포되지 않았거나 일시적인 오류입니다. 조건 충족 0건이 아닙니다.</p>
            : <>
              <div className="screen-meta heatmap-meta">
                {markets.map(market => <MarketNote key={market} market={market} meta={data.markets[market]} />)}
                <QuoteStatus mode={result.refreshFailed ? 'failed' : markets.some(market => data.markets[market].status === 'stale') ? 'delayed' : 'judged'} observedAt={data.computedAt} />
                <p>신호 {total!.hits.toLocaleString('ko-KR')}건 · 종목 {total!.symbols.toLocaleString('ko-KR')}개</p>
              </div>
              {prefs.view === 'state' ? <States data={data} markets={markets} />
                : categories.map(category => category.id !== 'flow'
                  ? <Category key={category.id + prefs.market} id={category.id} name={category.name} data={data} markets={markets} />
                  // Investor flows exist for the domestic market only and are not collected: one line, not an empty card.
                  : markets.includes('KR') && <p key={category.id} className="heatmap-meta screen-unsupported">{category.name}{prefs.market === 'all' && ' (국내 전용)'} · 투자자별 수급을 수집하지 않아 판정하지 않습니다(미지원).</p>)}
            </>}
    {guide && <SignalGuide onClose={() => setGuide(false)} />}
  </div>
}
