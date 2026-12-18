import { QuoteStatus } from '../ui/QuoteStatus'
import { useContext } from 'react'
import { ArrowUpRight, Radar } from 'lucide-react'
import { href } from '../../services/routes'
import { interleave, isRisk, marketName, selectedMarkets, signalAge, useScreenOverview, type ScreenRow } from '../../services/screener'
import { WatchContext } from '../watch/WatchStar'
import { ScreenerRow } from './ScreenerRow'
import { pickSignalRows } from '../../services/signalPick'
import { DataSourceInfo } from '../InfoTip'

const shown = 4
const all = selectedMarkets('all')
const count = (value: number) => value.toLocaleString('ko-KR')

/** Home summary of the screener result: how many stocks signal, by direction, and at most four of them. */
export function SignalWidget({ live, signedIn, first = 'KR', trading = false }: { live: boolean; signedIn: boolean
  /** The market the current session is about; it leads the rows and the basis dates. */
  first?: 'KR' | 'US'
  /** That market is trading now, so prices move after the close the signals were judged on. */
  trading?: boolean }) {
  const markets = [...all].sort((a, b) => Number(b === first) - Number(a === first))
  const watch = useContext(WatchContext)
  const result = useScreenOverview(live && signedIn, watch?.selected ?? [])
  const data = result?.data
  const watched = new Set((watch?.selected ?? []).map(item => item.market + ':' + item.symbol))
  // A stock is the same stock only in the same market.
  const key = (row: ScreenRow) => row.m + ':' + row.s
  // Watchlist stocks with a new signal, then other new ones, then continuing ones, then approaching ones.
  const fresh = (row: ScreenRow) => signalAge(row) === 'fresh' && data?.markets[row.m].status !== 'stale'
  const weight = (row: ScreenRow) => (fresh(row) ? (watched.has(key(row)) ? 0 : 1) : signalAge(row) === 'approach' ? 3 : 2) * 10 + (watched.has(key(row)) ? 0 : 1)
  // Earlier one-day confirmations and signals that were left are not today's signals; the full list shows them as past.
  const rows = (data ? [...data.watch, ...Object.values(data.top).flatMap(top => markets.flatMap(market => top[market] ?? []))] : []).filter(row => signalAge(row) !== 'past')
  const pick = (from: ScreenRow[], risk: boolean) => {
    const own = (market: ScreenRow['m']) => from.filter(row => row.m === market && isRisk(row) === risk)
      .sort((a, b) => weight(a) - weight(b) || a.age - b.age || b.money - a.money)
    // Each market keeps its own turnover order; the priority still decides across markets.
    return interleave(markets.map(own)).sort((a, b) => weight(a) - weight(b) || a.age - b.age)
  }
  // Each section has its own rows: with one shared cap, today's signals would use it up and the other section would look empty.
  const part = (from: ScreenRow[], size: number) => pickSignalRows(pick(from, false), pick(from, true), key, size)
  const today = part(rows.filter(fresh), shown)
  const todayKeys = new Set(today.map(key))
  const parts = [['신규 확인', today], ['유지·관찰', part(rows.filter(row => !fresh(row) && !todayKeys.has(key(row))), 3)]] as const
  const total = (read: (summary: NonNullable<typeof data>['summary']['KR']) => number) => markets.reduce((sum, market) => sum + read(data!.summary[market]), 0)
  const judged = !!data && markets.some(market => data.markets[market].tradingDate && data.markets[market].status !== 'failed')
  const unique = !!data && markets.every(market => data.summary[market].unique)
  const split = !!data && unique && markets.every(market => data.summary[market].unique!.fresh !== undefined)
  const groups = !data ? [] : split
    ? [['up', '신규 확인', total(item => item.unique!.fresh!)], ['held', '유지', total(item => item.unique!.held!)], ['watch', '관찰', total(item => item.unique!.watch)], ['down', '하락 위험', total(item => item.unique!.risk!)]] as const
    : unique
    ? [['up', '상승', total(item => item.unique!.up)], ['down', '하락', total(item => item.unique!.down)], ['watch', '관찰', total(item => item.unique!.watch)]] as const
    : [['up', '상승', total(item => item.fresh + item.held)], ['down', '하락', total(item => item.risk)], ['watch', '관찰', total(item => item.approach)]] as const
  return <section className="panel signal-widget" aria-labelledby="signal-widget-title">
    <header className="side-card-head">
      <h2 id="signal-widget-title"><Radar size={16} strokeWidth={1.75} aria-hidden="true" />투자 신호
        {judged && <DataSourceInfo label="투자 신호 집계 기준">
          {markets.map(market => <p key={market}><strong>{marketName[market]}</strong> {data.markets[market].analyzed != null && `분석 대상 ${count(data.markets[market].analyzed!)}종목 · `}신호 해당 {count(data.summary[market].symbols)}종목{data.markets[market].tradingDate && ` · 기준일 ${data.markets[market].tradingDate}`}</p>)}
          <p><strong>신호 해당</strong> 접근·확인·유지·이탈 신호가 하나라도 있는 종목을 시장+종목코드로 한 번씩 센 수입니다. 두 시장의 값을 더해 표시합니다.</p>
          {split ? <><p><strong>신규 확인</strong> 최신 확정 일봉에서 새로 확인된 종목 · <strong>유지</strong> 이전 거래일에 발생해 최신 확정 일봉에서도 조건을 유지하는 종목 · <strong>관찰</strong> 조건에 접근 중인 종목 · <strong>하락 위험</strong> 현재 하락·이탈 위험 신호(접근·확인·유지)가 있는 종목</p>
            <p>앞의 세 그룹은 위험 신호를 뺀 신호만 셉니다. 한 종목에 여러 신호가 있으면 여러 그룹에 함께 들어가므로 합은 신호 해당 종목 수와 다릅니다. 이전 거래일의 1회성 확인과 이미 벗어난 신호는 과거 신호이며 신규 확인에 넣지 않습니다.</p></>
          : unique ? <><p><strong>상승</strong> 위험 신호가 아닌 신호가 확인·유지 중인 종목 · <strong>하락</strong> 하락·이탈 위험 신호가 있는 종목 · <strong>관찰</strong> 위험 신호가 아닌 신호에 접근 중인 종목</p>
            <p>한 종목에 여러 신호가 있으면 여러 그룹에 함께 들어갑니다. 그래서 세 그룹의 합은 신호 해당 종목 수와 다르고, 이탈 상태만 있는 종목은 상승·관찰에 들어가지 않습니다.</p></>
            : <p>아래 수치는 종목 수가 아니라 신호 건수입니다. 한 종목의 여러 신호가 각각 세어집니다.</p>}
          <p>확정 일봉으로 계산하며 열람 권한에 따라 포함되는 신호가 같게 적용됩니다.</p>
        </DataSourceInfo>}</h2>
      <a className="text-link" href={href('compare')}>더 보기<ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" /></a>
    </header>
    {!live ? <p className="side-empty">실제 시세가 연결된 환경에서 제공합니다.</p>
      : !signedIn ? <p className="side-empty">승인된 회원에게 제공합니다.</p>
        : !result ? <p className="side-empty" role="status">신호를 불러오는 중입니다.</p>
          : !data ? <p className="side-empty" role="status">신호를 불러오지 못했습니다. 신호 0건이 아닙니다.</p>
            : !judged ? <p className="side-empty" role="status">판정에 필요한 데이터가 없습니다. 신호 0건이 아닙니다.</p>
              : <>
                <QuoteStatus mode={result.refreshFailed ? 'failed' : markets.some(market => data.markets[market].status === 'stale') ? 'delayed' : 'judged'} observedAt={data.computedAt} />
                <dl className="signal-summary">{groups.map(([id, label, value]) =>
                  <div key={id} data-field={id === 'down' ? 'risk' : id}><dt>{label}</dt><dd className="num">{count(value)}{unique ? '종목' : '건'}</dd></div>)}</dl>
                <p className="heatmap-meta">최신 확정 일봉 기준 · {markets.map(market => {
                  const meta = data.markets[market]
                  const state = meta.pendingBoards?.length ? `(${meta.pendingBoards.join('·')} 미수집)` : meta.status === 'stale' ? '(이전 결과)' : ''
                  return `${marketName[market]} ${meta.status === 'failed' ? '계산 실패' : meta.status === 'unsupported' ? '미지원' : meta.tradingDate ?? '데이터 없음'}${state}`
                }).join(' · ')}{trading && ' · 장중 가격 미반영'}</p>
                {parts.map(([title, part]) => <section key={title} className="screen-part">
                  <h3 className="screen-part-title">{title}{part.length > 0 && <small> · {part.length}종목 표시</small>}</h3>
                  {part.length ? <ul className="screen-list">{part.map(row => <ScreenerRow key={key(row)} row={row} extra={(row.all?.length ?? 1) - 1} />)}</ul>
                    : <p className="side-empty">{title === '신규 확인' ? '표시할 신규 확인 종목이 없습니다.' : '이 요약에 표시할 종목이 없습니다. 전체 목록은 더 보기에서 확인할 수 있습니다.'}</p>}
                </section>)}
              </>}
  </section>
}
