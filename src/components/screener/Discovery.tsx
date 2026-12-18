import { useContext, useState, useSyncExternalStore } from 'react'
import { listingOf, rowName, signalById, stateNames, type SignalState } from '../../services/screener'
import { changeText, closeText, excludedText, filterRows, reasonText, riskLabels, shownState, shownStrategies, stateLabels, strategies, strategyById,
  totalOf, useDiscovery, valueLines, type DiscoveryMarket, type DiscoveryRow, type DiscoveryState, type StrategyFilter } from '../../services/discovery'
import { stockHref } from '../../services/marketListings'
import { href } from '../../services/routes'
import { LoadingSkeleton } from '../LoadingSkeleton'
import { InfoTip } from '../InfoTip'
import { WatchContext, WatchStar } from '../watch/WatchStar'
import { LongBreakout } from './LongBreakout'
import { longStrategy } from '../../../vps-api/discovery-signals-provider.mjs'

type Market = 'KR' | 'US'
const markets: readonly [Market, string][] = [['KR', '국내'], ['US', '미국']]
const states: readonly [DiscoveryState | 'current', string][] = [['current', '전체'], ['new', stateLabels.new], ['kept', stateLabels.kept], ['released', stateLabels.released]]
const scope = { KR: 'KOSPI·KOSDAQ 일반 주식', US: '수집 중인 미국 종목(미국 전체 시장이 아님)' }

const phoneQuery = '(max-width: 767.98px)'
const subscribe = (change: () => void) => {
  const media = matchMedia(phoneQuery)
  media.addEventListener('change', change)
  return () => media.removeEventListener('change', change)
}

const tone = (value: number) => !value ? 'flat' : value > 0 ? 'up' : 'down'
const named = (row: DiscoveryRow) => rowName(row)

function Evidence({ row, date }: { row: DiscoveryRow; date: string }) {
  return <InfoTip label={named(row) + ' 선정 근거'}>
    {row.strategies.map(item => <div key={item.id} className="discovery-evidence">
      <p><strong>{strategyById(item.id)?.name ?? item.id}</strong> · {stateLabels[item.st]} · 최초 {item.first}</p>
      <ul>{strategyById(item.id)?.rules.map(rule => <li key={rule}>{rule}</li>)}</ul>
    </div>)}
    <dl className="discovery-values">{valueLines(row).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {row.risks.map(risk => <p key={risk.id}>{riskLabels[risk.id]?.name}: {riskLabels[risk.id]?.rule}</p>)}
    {!!row.signals?.length && <p><strong>투자 신호</strong> {row.signals.map(hit => `${signalById(hit.sig)?.name ?? hit.sig}(${stateNames[hit.st as SignalState] ?? hit.st})`).join(', ')}</p>}
    <p>{date} 확정 일봉으로 계산했습니다. 장중 시세는 반영하지 않으며, 매수 권유나 상승 예측이 아닙니다.</p>
  </InfoTip>
}

const testLink = (row: DiscoveryRow, strategy: StrategyFilter) => href('compare') + '?view=backtest&market=' + row.m + '&symbol=' + encodeURIComponent(row.s)
  + '&strategy=' + encodeURIComponent(strategy !== 'all' ? strategy : row.strategies.find(item => item.st !== 'released')?.id ?? row.strategies[0]?.id ?? 'uptrend')
const testHref = (row: DiscoveryRow, strategy: StrategyFilter) => <a className="button button-sm" href={testLink(row, strategy)}>백테스트</a>

function Risks({ row }: { row: DiscoveryRow }) {
  return row.risks.length ? <span className="discovery-risks">{row.risks.map(risk => <span key={risk.id}>{riskLabels[risk.id]?.name ?? risk.id}</span>)}</span> : null
}

function Table({ rows, strategy, date }: { rows: DiscoveryRow[]; strategy: StrategyFilter; date: string }) {
  const watch = useContext(WatchContext)
  return <div className="discovery-scroll"><table className="discovery-table">
    <thead><tr><th scope="col"><span className="sr-only">관심종목</span></th><th scope="col">종목</th><th scope="col">기준 종가</th><th scope="col">등락률</th>
      <th scope="col">발굴 전략</th><th scope="col">선정 근거</th><th scope="col">위험 요소</th><th scope="col">최초 발굴일</th><th scope="col"><span className="sr-only">작업</span></th></tr></thead>
    <tbody>{rows.map(row => {
      const listing = listingOf(row, watch?.selected ?? []), name = named(row), shown = shownState(row, strategy), list = shownStrategies(row, strategy)
      return <tr key={row.s}>
        <td><WatchStar item={listing} name={name} /></td>
        <th scope="row"><a href={stockHref(listing)}>{name}</a><small>{row.m === 'KR' ? row.x : '미국'} · {row.s}</small></th>
        <td className="num">{closeText(row)}</td>
        <td className={'num ' + tone(row.change)}>{changeText(row)}</td>
        <td className="discovery-strategies"><span className="discovery-state" data-state={shown.st}>{stateLabels[shown.st]}</span>
          {list.map(item => <span key={item.id} className="discovery-strategy">{strategyById(item.id)?.name ?? item.id}</span>)}</td>
        <td className="discovery-reason">{reasonText(row, strategy)}</td>
        <td>{row.risks.length ? <Risks row={row} /> : <span className="discovery-none">—</span>}</td>
        <td className="num">{shown.first}</td>
        <td className="discovery-actions"><Evidence row={row} date={date} /><a className="button button-sm" href={stockHref(listing)}>차트 분석</a>{testHref(row, strategy)}</td>
      </tr>
    })}</tbody>
  </table></div>
}

/** Phones: the standard screener stock row. */
function Rows({ rows, strategy, date }: { rows: DiscoveryRow[]; strategy: StrategyFilter; date: string }) {
  const watch = useContext(WatchContext)
  return <ul className="screen-list">{rows.map(row => {
    const listing = listingOf(row, watch?.selected ?? []), name = named(row), shown = shownState(row, strategy), list = shownStrategies(row, strategy)
    return <li key={row.s} className="screen-row discovery-row">
      <WatchStar item={listing} name={name} />
      <a href={stockHref(listing)}>
        <span className="screen-avatar" aria-hidden="true">{[...name][0]}</span>
        <span className="screen-name"><strong>{name}</strong><small>{row.m === 'KR' ? row.x : '미국'} · {row.s}</small></span>
        <span className="screen-signal">
          <b>{strategyById((strategy !== 'all' ? strategy : list[0]?.id) ?? '')?.name}{strategy === 'all' && list.length > 1 && <span className="screen-extra"> 외 {list.length - 1}개</span>}</b>
          <small><span className="discovery-state" data-state={shown.st}>{stateLabels[shown.st]}</span> <span className="num">· 최초 {shown.first}</span></small>
          <small className="discovery-reason">{reasonText(row, strategy)}</small>
          <Risks row={row} />
        </span>
        <span className="screen-metric num">{closeText(row)} <span className={tone(row.change)}>{changeText(row)}</span></span>
      </a>
      <Evidence row={row} date={date} />{testHref(row, strategy)}
    </li>
  })}</ul>
}

const analyzedAt = (iso: string) => new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })

export function Result({ market, data, scope: scopeText = scope[market], owner = false }: { market: Market; data: DiscoveryMarket; scope?: string; owner?: boolean }) {
  const phone = useSyncExternalStore(subscribe, () => matchMedia(phoneQuery).matches, () => false)
  const [strategy, setStrategy] = useState<StrategyFilter>('all')
  const [state, setState] = useState<DiscoveryState | 'current'>('current')
  const [limit, setLimit] = useState(6)
  if (data.status === 'unsupported') return <p className="panel state" role="status">이 시장은 자동발굴을 지원하지 않습니다.</p>
  if (data.status === 'preparing') return <p className="panel state" role="status">첫 분석을 기다리는 중입니다. 일별 수집 데이터로 서버가 계산하면 표시됩니다.</p>
  if (!data.rows || !data.tradingDate) return <p className="panel state" role="status">자동발굴 분석에 실패했습니다. 발굴 종목이 0개라는 뜻이 아닙니다.</p>
  const rows = filterRows(data.rows, strategy, state), date = data.tradingDate, excluded = excludedText(data.excluded)
  const total = totalOf(data, strategy, state) ?? rows.length
  return <>
    <div className="discovery-meta">
      <dl>
        <div><dt>분석 기준일</dt><dd className="num">{date}</dd></div>
        <div><dt>분석 완료</dt><dd className="num">{data.analyzedAt ? analyzedAt(data.analyzedAt) + ' KST' : '—'}</dd></div>
        <div><dt>분석 대상</dt><dd className="num">{data.analyzed?.toLocaleString('ko-KR')}종목</dd></div>
        <div><dt>발굴</dt><dd className="num">{data.found?.toLocaleString('ko-KR')}종목</dd></div>
      </dl>
      <InfoTip label="자동발굴 기준">
        <p>대상: {scopeText}. 수집된 {data.universe?.toLocaleString('ko-KR')}종목 중 {data.analyzed?.toLocaleString('ko-KR')}종목을 판정했습니다.</p>
        {excluded && <p>제외: {excluded}</p>}
        <p>ETF·ETN은 분석하지 않습니다.</p>
        <p>신규는 기준일 종가에서 처음 조건을 충족, 유지는 직전 거래일에 이어 충족, 해제는 직전 거래일까지 충족했다가 벗어난 상태입니다. 최초 발굴일은 저장된 일봉에서 연속 충족이 시작된 날입니다.</p>
        {strategies.map(item => <div key={item.id} className="discovery-evidence"><p><strong>{item.name}</strong></p><ul>{item.rules.map(rule => <li key={rule}>{rule}</li>)}</ul></div>)}
        <p>종합 점수는 쓰지 않습니다. 조건 충족 여부만 표시하며 상승 확률이나 기대수익률이 아닙니다.</p>
      </InfoTip>
    </div>
    {data.status === 'stale' && <p className="data-message" data-state="info" role="status">{data.pendingDate
      ? `${data.pendingDate} 수집이 끝나지 않아 ${date} 기준의 이전 분석 결과를 표시합니다.` : `최신 수집·분석을 확인하지 못해 ${date} 기준의 이전 결과를 표시합니다.`}</p>}
    {data.partial && <p className="data-message" data-state="info" role="status">일부 종목은 아직 {date} 일봉이 수집되지 않았습니다.</p>}
    <div className="screen-chips" role="group" aria-label="발굴 전략">
      <button type="button" className="chip" aria-pressed={strategy === 'all'} onClick={() => { setStrategy('all'); setLimit(6) }}>전체 <b>{data.found}</b></button>
      {strategies.map(item => <button key={item.id} type="button" className="chip" aria-pressed={strategy === item.id}
        onClick={() => { setStrategy(item.id); setLimit(6) }}>{item.name} <b>{data.counts?.[item.id] ?? 0}</b></button>)}
      {market === 'KR' && <button type="button" className="chip" aria-pressed={strategy === longStrategy.id}
        onClick={() => setStrategy(longStrategy.id)}>{longStrategy.name} <b>{data.long?.total ?? '—'}</b></button>}
    </div>
    {strategy === longStrategy.id ? <LongBreakout data={data.long} date={date} owner={owner} /> : <>
    <div className="segmented segmented-sm discovery-states" role="group" aria-label="발굴 상태">
      {states.map(([id, label]) => <button key={id} type="button" aria-pressed={state === id} onClick={() => { setState(id); setLimit(6) }}>{label}</button>)}
    </div>
    <section className="panel discovery-list" aria-label="발굴 종목">
      {rows.length ? (phone ? <Rows rows={rows.slice(0, limit)} strategy={strategy} date={date} /> : <Table rows={rows.slice(0, limit)} strategy={strategy} date={date} />)
        : <p className="state" role="status">{total > 0 ? '해당 종목이 조회 범위 밖에 있습니다.' : state === 'released' ? '해제된 종목이 없습니다.' : '조건을 충족한 종목이 없습니다.'}</p>}
      {total > rows.length && <p className="heatmap-meta" role="status">전체 {total.toLocaleString('ko-KR')}종목 중 {rows.length.toLocaleString('ko-KR')}종목을 조회할 수 있습니다. 응답 크기 제한으로 상태별 상위 600종목까지만 제공합니다.</p>}
      {rows.length > limit && <button type="button" className="button button-sm" onClick={() => setLimit(value => value + 100)}>나머지 {rows.length - limit}개 보기</button>}
    </section>
    </>}
  </>
}

export function Discovery({ live, signedIn, initial, owner = false }: { live: boolean; signedIn: boolean; initial: Market; owner?: boolean }) {
  const [market, setMarket] = useState<Market>(initial)
  const result = useDiscovery(live && signedIn)
  return <>
    <div className="screen-toolbar"><div className="segmented segmented-sm" role="group" aria-label="발굴 시장">
      {markets.map(([id, label]) => <button key={id} type="button" aria-pressed={market === id} onClick={() => setMarket(id)}>{label}</button>)}
    </div></div>
    {!live ? <p className="panel state" role="status">자동발굴은 실제 시세가 연결된 환경에서 제공합니다.</p>
      : !signedIn ? <p className="panel state" role="status">자동발굴은 승인된 회원에게 제공합니다. 로그인해 주세요.</p>
        : !result ? <LoadingSkeleton message="발굴 결과를 불러오는 중입니다." shape="rows" />
          : !result.data ? <p className="panel state" role="status">발굴 결과를 불러오지 못했습니다. 서버에 자동발굴이 아직 배포되지 않았거나 일시적인 오류입니다.</p>
            : <Result key={market} market={market} data={result.data.markets[market]} owner={owner} />}
  </>
}
