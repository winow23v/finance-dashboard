import { useContext, useMemo, useState } from 'react'
import { longReasonLabels, longStrategy, longTechLabels, scenarioOf, type LongRow, type LongTech } from '../../../vps-api/discovery-signals-provider.mjs'
import type { DiscoveryLong } from '../../services/discovery'
import { flowSummary, parseFlowRows, parseThemes, themesOf, type ThemeRow } from '../../services/themes'
import { usePublicData } from '../../services/usePublicData'
import { createRequestCache } from '../../services/requestCache'
import { financialNumber, financialPercent, shareVolume } from '../../services/financialNumbers'
import { listingOf } from '../../services/screener'
import { stockHref } from '../../services/marketListings'
import { DisplayPrice } from '../DisplayCurrency'
import { InfoTip } from '../InfoTip'
import { ProgressiveList } from '../ui/ProgressiveList'
import { WatchContext, WatchStar } from '../watch/WatchStar'

const themeCache = createRequestCache<ReturnType<typeof parseThemes>>(1, 5 * 60_000)
const flowCache = createRequestCache<ReturnType<typeof parseFlowRows>>(8, 5 * 60_000)
const techs: readonly (LongTech | 'all')[] = ['all', 'met', 'near', 'overheated']
const tone = (value: number) => !value ? 'flat' : value > 0 ? 'up' : 'down'
const won = (value: number) => financialNumber(value, 0) + '원'
const eok = (value: number | null) => value === null ? '미확인' : financialNumber(value / 1e8, 0) + '억원'
const times = (value: number | null) => value === null ? '—' : financialNumber(value, 1) + '배'

function Facts({ items }: { items: readonly (readonly [string, string])[] }) {
  return <dl className="lb-facts">{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd className="num">{value}</dd></div>)}</dl>
}

/** Owner only, read when the detail is opened: one request for the one stock being looked at. */
function Flows({ symbol }: { symbol: string }) {
  const result = usePublicData(`/api/v1/market/kr/stocks/${encodeURIComponent(symbol)}/flows`, 0, parseFlowRows, 15_000, false, flowCache)
  if (!result) return <p className="heatmap-meta" role="status">투자자 수급을 불러오는 중입니다.</p>
  const summary = result.data && flowSummary(result.data.rows)
  if (!summary) return <p className="heatmap-meta" role="status">투자자 수급 미확인</p>
  return <>
    <h4>외국인·기관 누적 순매수(주) <small>{summary.date} 확정</small></h4>
    <Facts items={summary.windows.map(item => [`${item.days}일`, `외 ${item.foreign === null ? '—' : shareVolume(item.foreign)} · 기 ${item.institution === null ? '—' : shareVolume(item.institution)}`] as const)} />
    <p className="heatmap-meta">연속 순매수: 외국인 {summary.streak.foreign}일 · 기관 {summary.streak.institution}일</p>
  </>
}

function Scenario({ row }: { row: LongRow }) {
  const plan = scenarioOf(row)
  return <>
    <h4>모의 매매 시나리오 <small>백테스트·모의투자용 규칙 계산, 거래 권유 아님</small></h4>
    {!plan.ok ? <p className="heatmap-meta">{plan.reason}</p> : <>
      <Facts items={[
        ['1차 진입 구간', `${won(plan.first[0])} ~ ${won(plan.first[1])}`], ['2차 진입(눌림목)', `${won(plan.second[0])} ~ ${won(plan.second[1])}`],
        ['손절 기준', won(plan.stop)], [`1차 목표 (${plan.target1Basis})`, won(plan.target1)], ['2차 목표', won(plan.target2)],
        ['예상 손익비', financialNumber(plan.ratio, 1) + ' : 1'], ['진입 제외 시가', `${won(plan.gapLimit)} 초과`]]} />
      <p className="heatmap-meta">2차 진입은 종가가 SMA480 위를 지키는 것을 확인한 뒤의 구간입니다. 목표가 도달을 보장하지 않으며 주문과 연결되지 않습니다.</p>
    </>}
  </>
}

function Card({ row, date, themes, owner }: { row: LongRow; date: string; themes: ThemeRow[] | null; owner: boolean }) {
  const watch = useContext(WatchContext)
  const [open, setOpen] = useState(false)
  const listing = listingOf(row, watch?.selected ?? []), name = row.n || row.s
  const mine = themes ? themesOf(themes, row.s) : []
  const theme = !mine.length ? '테마 미확인' : mine.some(item => item.strong) ? '테마 강세' : '테마 외'
  return <li className="lb-card">
    <div className="lb-head">
      <WatchStar item={listing} name={name} />
      <a href={stockHref(listing)}><strong>{name}</strong><small>{row.x} · {row.s}</small></a>
      <span className="lb-price"><DisplayPrice value={row.close} currency="KRW" /><span className={'num ' + tone(row.change)}>{financialPercent(row.change, true)}</span></span>
    </div>
    <p className="lb-chips">
      <span data-kind="final">미확인</span>
      <span data-kind={row.tech}>가격·거래량 {longTechLabels[row.tech]}</span>
      {owner && <span data-kind={theme === '테마 강세' ? 'met' : 'plain'}>{theme}</span>}
      {row.reasons.map(reason => <span key={reason} data-kind="risk">{longReasonLabels[reason]}</span>)}
      {row.capUnknown && <span data-kind="risk">시가총액 미확인</span>}
    </p>
    <Facts items={[['거래량', times(row.volumeRatio)], ['480일선 이격', financialPercent(row.gap, true)],
      ['돌파 경과', row.breakout.sessionsAgo ? `${row.breakout.sessionsAgo}거래일` : '당일'], ['시가총액', eok(row.marketCap)]]} />
    <details className="lb-detail" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>상세 분석</summary>
      {open && <>
        <Facts items={[['시가', won(row.open)], ['고가', won(row.high)], ['저가', won(row.low)], ['종가', won(row.close)], ['거래대금', eok(row.money)],
          ['SMA480', won(row.sma)], ['돌파일', row.breakout.date], ['돌파일 거래량', times(row.breakout.volumeRatio)],
          ['EMA20', row.values.ema20 === null ? '—' : won(row.values.ema20)], ['EMA50', row.values.ema50 === null ? '—' : won(row.values.ema50)],
          ['RSI(14)', row.values.rsi === null ? '—' : financialNumber(row.values.rsi, 1)], ['MACD 히스토그램', row.values.macd === null ? '—' : financialNumber(row.values.macd, 1)],
          ['ATR(14)', row.values.atr === null ? '—' : won(row.values.atr)]]} />
        {mine.map(item => <div key={item.name}>
          <h4>{item.name} <small>수동 분류 {item.members.length}종목 기준</small></h4>
          <Facts items={[...[5, 10, 20].map(days => [`${days}일 중앙값`, item.median[days] === null ? '—' : financialPercent(item.median[days]!, true)] as const),
            ['상승 비율(5일)', item.rising[5] === null ? '—' : financialNumber(item.rising[5]!, 0) + '%'],
            ['시장 대비(5일)', item.relative[5] === null ? '—' : financialPercent(item.relative[5]!, true)],
            ['거래대금 5일/20일', item.turnoverChange === null ? '—' : financialPercent(item.turnoverChange, true)]]} />
        </div>)}
        {owner && <Flows symbol={row.s} />}
        <Scenario row={row} />
        <p className="heatmap-meta">{date} KRX 확정 일봉·시가총액 기준. 시간외·NXT 시세는 반영하지 않습니다.</p>
        <a className="button button-sm" href={stockHref(listing)}>차트 분석</a>
      </>}
    </details>
  </li>
}

export function LongBreakout({ data, date, owner }: { data: DiscoveryLong | undefined; date: string; owner: boolean }) {
  const [tech, setTech] = useState<LongTech | 'all'>('all')
  const themeResult = usePublicData(owner ? '/api/v1/discovery/themes' : undefined, 0, parseThemes, 15_000, false, themeCache)
  const themes = themeResult?.data?.themes ?? null
  const rows = useMemo(() => data?.rows.filter(row => tech === 'all' || row.tech === tech) ?? [], [data, tech])
  if (!data) return <p className="panel state" role="status">480일선 분석 결과가 아직 없습니다. 0종목이라는 뜻이 아닙니다.</p>
  return <section className="panel lb" aria-label={longStrategy.name}>
    <div className="section-heading ui-list-heading"><h2 className="with-info">{longStrategy.name}
      <InfoTip label={longStrategy.name + ' 기준'}>
        <ul>{longStrategy.rules.map(rule => <li key={rule}>{rule}</li>)}</ul>
        <p>일봉 {data.minBars}개 이상인 종목만 판정합니다. 가격이 끊긴 종목(분할 등)은 끊긴 뒤의 일봉만 셉니다.</p>
        <p>관리·투자경고·투자위험 지정 여부를 확인할 자료가 없어 최종 판정은 모두 미확인입니다. 거래가 없는 종목은 제외합니다.</p>
        <p>상한가에 가까운 상승(+25%)·5일 급등·이격도 10% 초과는 과열로 분류합니다.</p>
        {owner && <p>테마는 수동으로 분류한 종목만의 가격·거래대금 비교이며, 자금 유입을 뜻하지 않습니다.</p>}
      </InfoTip></h2></div>
    <p className="heatmap-meta" role="status">판정 {data.judged.toLocaleString('ko-KR')}종목 · 일봉 부족·지연 {data.insufficient.toLocaleString('ko-KR')}종목 미판정{data.unknownClass > 0 && ` · 주식 종류 미확인 ${data.unknownClass.toLocaleString('ko-KR')}종목 미판정`}
      {data.judged === 0 && ' (장기 일봉이 아직 모이지 않았습니다. 조건 충족 0종목이 아닙니다)'}</p>
    <div className="segmented segmented-sm" role="group" aria-label="분류">
      {techs.map(id => <button key={id} type="button" aria-pressed={tech === id} onClick={() => setTech(id)}>{id === 'all' ? '전체' : longTechLabels[id]}</button>)}
    </div>
    {rows.length ? <ProgressiveList key={tech} rows={rows}>{visible => <ul className="lb-list">{visible.map(row => <Card key={row.s} row={row} date={date} themes={themes} owner={owner} />)}</ul>}</ProgressiveList>
      : data.judged > 0 && <p className="state" role="status">해당하는 종목이 없습니다.</p>}
    <p className="heatmap-meta">과거 시가총액·지정 상태·테마 자료가 없고 보관 일봉이 최대 500거래일이어서, 이 전략의 백테스트는 아직 지원하지 않습니다.</p>
  </section>
}
