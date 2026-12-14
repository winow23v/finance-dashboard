import { useContext } from 'react'
import { ArrowUpRight, Radar } from 'lucide-react'
import { href } from '../../services/routes'
import { interleave, isRisk, marketName, selectedMarkets, useScreenOverview, type ScreenRow } from '../../services/screener'
import { WatchContext } from '../watch/WatchStar'
import { ScreenerRow } from './ScreenerRow'

const shown = 4
const markets = selectedMarkets('all')
const count = (value: number) => value.toLocaleString('ko-KR')

/** Home summary of the screener result: how many stocks signal, by direction, and at most four of them. */
export function SignalWidget({ live, signedIn }: { live: boolean; signedIn: boolean }) {
  const watch = useContext(WatchContext)
  const result = useScreenOverview(live && signedIn, watch?.selected ?? [])
  const data = result?.data
  const watched = new Set((watch?.selected ?? []).map(item => item.market + ':' + item.symbol))
  // A stock is the same stock only in the same market.
  const key = (row: ScreenRow) => row.m + ':' + row.s
  // Watchlist stocks with a new signal, then other new ones, then continuing ones, then approaching ones.
  const weight = (row: ScreenRow) => (watched.has(key(row)) && row.st === 'confirmed' ? 0 : row.st === 'confirmed' ? 1 : row.st === 'held' ? 2 : 3) * 10 + (watched.has(key(row)) ? 0 : 1)
  const rows = data ? [...data.watch, ...Object.values(data.top).flatMap(top => markets.flatMap(market => top[market] ?? []))] : []
  const seen = new Set<string>()
  const pick = (risk: boolean) => {
    const own = (market: ScreenRow['m']) => rows.filter(row => row.m === market && isRisk(row) === risk)
      .sort((a, b) => weight(a) - weight(b) || a.age - b.age || b.money - a.money)
      .filter(row => !seen.has(key(row)) && seen.add(key(row)))
    // Each market keeps its own turnover order; the priority still decides across markets.
    return interleave(markets.map(own)).sort((a, b) => weight(a) - weight(b) || a.age - b.age)
  }
  const rising = pick(false), falling = pick(true)
  // One place is kept for a risk signal, so a list of rises never hides them all.
  const list = [...rising.slice(0, shown - Math.min(1, falling.length)), ...falling].slice(0, shown)
  const total = (read: (summary: NonNullable<typeof data>['summary']['KR']) => number) => markets.reduce((sum, market) => sum + read(data!.summary[market]), 0)
  const judged = !!data && markets.some(market => data.markets[market].tradingDate && data.markets[market].status !== 'failed')
  const unique = !!data && markets.every(market => data.summary[market].unique)
  const groups = !data ? [] : unique
    ? [['up', '상승', total(item => item.unique!.up)], ['down', '하락', total(item => item.unique!.down)], ['watch', '관찰', total(item => item.unique!.watch)]] as const
    : [['up', '상승', total(item => item.fresh + item.held)], ['down', '하락', total(item => item.risk)], ['watch', '관찰', total(item => item.approach)]] as const
  return <section className="panel signal-widget" aria-labelledby="signal-widget-title">
    <header className="side-card-head">
      <h2 id="signal-widget-title"><Radar size={16} strokeWidth={1.75} aria-hidden="true" />오늘의 투자 신호
        {judged && <span className="signal-badge num" aria-label={'신호가 있는 종목 ' + count(total(item => item.symbols)) + '개'}>{count(total(item => item.symbols))}종목</span>}</h2>
      <a className="text-link" href={href('compare')}>더 보기<ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" /></a>
    </header>
    {!live ? <p className="side-empty">실제 시세가 연결된 환경에서 제공합니다.</p>
      : !signedIn ? <p className="side-empty">승인된 회원에게 제공합니다.</p>
        : !result ? <p className="side-empty" role="status">신호를 불러오는 중입니다.</p>
          : !data ? <p className="side-empty" role="status">신호를 불러오지 못했습니다. 신호 0건이 아닙니다.</p>
            : !judged ? <p className="side-empty" role="status">판정에 필요한 데이터가 없습니다. 신호 0건이 아닙니다.</p>
              : <>
                <dl className="signal-summary">{groups.map(([id, label, value]) =>
                  <div key={id} data-field={id === 'down' ? 'risk' : id}><dt>{label}</dt><dd className="num">{count(value)}{unique ? '종목' : '건'}</dd></div>)}</dl>
                <p className="heatmap-meta">{markets.map(market => {
                  const meta = data.markets[market]
                  return `${marketName[market]} ${meta.status === 'failed' ? '계산 실패' : meta.status === 'unsupported' ? '미지원' : meta.tradingDate ?? '데이터 없음'}${meta.status === 'stale' ? '(이전 결과)' : ''}`
                }).join(' · ')} 기준</p>
                {list.length ? <ul className="screen-list">{list.map(row => <ScreenerRow key={key(row)} row={row} extra={(row.all?.length ?? 1) - 1} />)}</ul>
                  : <p className="side-empty">조건을 충족한 종목이 없습니다.</p>}
              </>}
  </section>
}
