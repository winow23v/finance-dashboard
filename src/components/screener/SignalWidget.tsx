import { useContext, useState, useSyncExternalStore } from 'react'
import { ArrowUpRight, Radar } from 'lucide-react'
import { href } from '../../services/routes'
import { groups, interleave, isRisk, loadPrefs, marketFilters, marketName, savePrefs, selectedMarkets, useScreenOverview, type ScreenRow } from '../../services/screener'
import { WatchContext } from '../watch/WatchStar'
import { ScreenerRow } from './ScreenerRow'

const narrow = () => matchMedia('(max-width: 767.98px)')
const watchNarrow = (change: () => void) => { const query = narrow(); query.addEventListener('change', change); return () => query.removeEventListener('change', change) }

/** Home summary of the same screener result: one row per stock, watchlist first, risk signals kept apart. */
export function SignalWidget({ live, signedIn }: { live: boolean; signedIn: boolean }) {
  const watch = useContext(WatchContext)
  const [prefs, setPrefs] = useState(loadPrefs)
  const mobile = useSyncExternalStore(watchNarrow, () => narrow().matches, () => false)
  const result = useScreenOverview(live && signedIn, watch?.selected ?? [])
  const data = result?.data
  const change = (patch: Partial<typeof prefs>) => { const next = { ...prefs, ...patch }; setPrefs(next); savePrefs(next) }
  const markets = selectedMarkets(prefs.market)
  const group = groups.find(item => item.id === prefs.group) ?? groups[0]
  const watched = new Set((watch?.selected ?? []).map(item => item.market + ':' + item.symbol))
  const key = (row: ScreenRow) => row.m + ':' + row.s
  // Watchlist stocks with a new signal, then other new ones, then continuing ones, then approaching ones.
  const weight = (row: ScreenRow) => (watched.has(key(row)) && row.st === 'confirmed' ? 0 : row.st === 'confirmed' ? 1 : row.st === 'held' ? 2 : 3) * 10 + (watched.has(key(row)) ? 0 : 1)
  const rows = data ? [...data.watch, ...group.signals.flatMap(id => markets.flatMap(market => data.top[id]?.[market] ?? []))]
    .filter(row => markets.includes(row.m) && group.signals.includes(row.sig)) : []
  const pick = (risk: boolean) => {
    const seen = new Set<string>()
    const own = (market: ScreenRow['m']) => rows.filter(row => row.m === market && isRisk(row) === risk)
      .sort((a, b) => weight(a) - weight(b) || a.age - b.age || b.money - a.money)
      .filter(row => !seen.has(key(row)) && seen.add(key(row)))
    // Each market keeps its own turnover order; the priority still decides across markets.
    return interleave(markets.map(own)).sort((a, b) => weight(a) - weight(b) || a.age - b.age)
  }
  const main = pick(false).slice(0, mobile ? 5 : 10), risk = pick(true).slice(0, 5)
  const sum = (field: 'fresh' | 'approach' | 'held' | 'risk') => markets.reduce((total, market) => total + (data?.summary[market][field] ?? 0), 0)
  return <section className="panel signal-widget" aria-labelledby="signal-widget-title">
    <header className="side-card-head">
      <h2 id="signal-widget-title"><Radar size={16} strokeWidth={1.75} aria-hidden="true" />오늘의 투자 신호</h2>
      <a className="text-link" href={href('compare')}>전체 보기<ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" /></a>
    </header>
    {!live ? <p className="side-empty">실제 시세가 연결된 환경에서 제공합니다.</p>
      : !signedIn ? <p className="side-empty">승인된 회원에게 제공합니다.</p>
        : !result ? <p className="side-empty" role="status">신호를 불러오는 중입니다.</p>
          : !data ? <p className="side-empty" role="status">신호를 불러오지 못했습니다(미배포 또는 일시 오류). 충족 0건이 아닙니다.</p>
            : <>
              <dl className="signal-summary">
                {([['fresh', '신규 확인'], ['approach', '조건 접근'], ['held', '조건 유지'], ['risk', '하락·이탈 위험']] as const).map(([field, label]) =>
                  <div key={field} data-field={field}><dt>{label}</dt><dd className="num">{sum(field).toLocaleString('ko-KR')}</dd></div>)}
              </dl>
              <p className="heatmap-meta">{markets.map(market => {
                const meta = data.markets[market]
                return `${marketName[market]} ${meta.status === 'failed' ? '계산 실패' : meta.status === 'unsupported' ? '미지원' : meta.tradingDate ?? '데이터 없음'}${meta.status === 'stale' ? '(이전 결과)' : ''}`
              }).join(' · ')} 기준(신호 건수) · 갱신 {new Date(data.computedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</p>
              <div className="segmented segmented-sm" role="group" aria-label="신호 시장">
                {marketFilters.map(([id, label]) => <button key={id} type="button" aria-pressed={prefs.market === id} onClick={() => change({ market: id })}>{label}</button>)}
              </div>
              <div className="screen-chips" role="group" aria-label="신호 종류">
                {groups.map(item => <button key={item.id} type="button" className="chip" aria-pressed={group.id === item.id} onClick={() => change({ group: item.id })}>{item.name}</button>)}
              </div>
              {group.id === 'flow' ? <p className="side-empty">개별 종목 수급을 수집하지 않아 판정하지 않습니다(미지원).</p>
                : main.length ? <ul className="screen-list">{main.map(row => <ScreenerRow key={key(row)} row={row} extra={(row.all?.length ?? 1) - 1} />)}</ul>
                  : <p className="side-empty">조건을 충족한 종목이 없습니다.</p>}
              {risk.length > 0 && <details className="signal-risk"><summary>하락·이탈 위험 {sum('risk').toLocaleString('ko-KR')}건 중 주요 종목</summary>
                <ul className="screen-list">{risk.map(row => <ScreenerRow key={key(row)} row={row} extra={(row.all?.length ?? 1) - 1} />)}</ul></details>}
            </>}
  </section>
}
