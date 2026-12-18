import { useMemo, useState } from 'react'
import { ProgressiveList } from '../ui/ProgressiveList'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { InfoTip } from '../InfoTip'
import { coveredYears } from '../../services/marketEvents'
import { monthCells, shiftMonth } from '../../services/realizedCalendar'
import { useSchedule } from '../../services/economicData'
import { categories, dDay, kstParts, monthEntries, upcomingMajor, type CalendarEntry, type Category } from '../../services/economicSchedule'
import { kstStamp } from '../../services/tossMarket'

const weekdays = ['일', '월', '화', '수', '목', '금', '토']
type MarketFilter = 'ALL' | 'KR' | 'US'
type CategoryFilter = 'all' | Category
type View = 'calendar' | 'list'

function EntryList({ entries, today, empty }: { entries: CalendarEntry[]; today: string; empty: string }) {
  if (!entries.length) return <p className="state" role="status">{empty}</p>
  return <ProgressiveList key={entries[0].date} rows={entries}>{rows => <ul className="market-calendar-list">{rows.map(entry => <li key={entry.date + entry.market + entry.title} data-kind={entry.dot}>
    <span className="market-calendar-when"><time dateTime={entry.date}>{entry.date.slice(5)}</time><small className="num">{dDay(entry.date, today)}</small></span>
    <span className="market-calendar-what"><strong>{entry.title}</strong>
      <small>{entry.market === 'KR' ? '한국' : '미국'} · {entry.time} · <span data-status={entry.status}>{entry.status}</span></small></span>
  </li>)}</ul>}</ProgressiveList>
}

/** Published release and meeting dates (through the API) together with the exchange dates the app already keeps. */
export function MarketCalendar({ live, revision }: { live: boolean; revision: number }) {
  const today = kstParts(Date.now()).date
  const [month, setMonth] = useState(today.slice(0, 7))
  const [picked, setPicked] = useState<string | null>(null)
  const [market, setMarket] = useState<MarketFilter>('ALL')
  const [category, setCategory] = useState<CategoryFilter>('all')
  const [view, setView] = useState<View>('calendar')
  const result = useSchedule(live, revision)
  const schedule = result?.data
  const published = useMemo(() => schedule?.events ?? [], [schedule])
  const shown = (entry: { market: string; category: string }) => (market === 'ALL' || entry.market === market) && (category === 'all' || entry.category === category)
  const entries = useMemo(() => monthEntries(month, published), [month, published]).filter(shown)
  // A category with nothing behind it (no connected source) is not offered.
  const offered = categories.filter(([id]) => id === 'market' || id === category || published.some(event => event.category === id))
  const next = upcomingMajor(published.filter(shown), Date.now(), 1)[0]
  const selected = view === 'calendar' && picked?.startsWith(month) ? picked : null
  const year = month.slice(0, 4)
  const missing = (['KR', 'US'] as const).filter(code => (market === 'ALL' || market === code) && !coveredYears[code].includes(year))
  const failed = live && result && (!schedule || result.refreshFailed)
  const down = schedule?.sources.filter(source => source.status !== 'ok') ?? []
  return <section className="panel market-calendar" aria-labelledby="market-calendar-title">
    <div className="panel-heading"><h2 id="market-calendar-title" className="with-info"><CalendarDays size={17} aria-hidden="true" /> 경제 일정
      <InfoTip label="일정 데이터 기준">
        {schedule?.sources.map(source => <p key={source.id}><strong>{source.name}</strong> {source.updatedAt ? `갱신 ${kstStamp(source.updatedAt)}` : '확인된 일정 없음'}{source.status === 'stale' && ' · 갱신 지연(이전 정상값)'}</p>)}
        <p>발표 시각이 공표된 일정은 한국시간 날짜에 표시하고 서머타임을 반영합니다. 날짜만 공표된 일정은 제공처의 날짜에 두며 시각을 추정하지 않습니다.</p>
        <p>BLS 발표 일정(CPI·고용보고서 등), 기업 실적, IPO는 연결된 제공처가 없어 표시하지 않습니다.</p>
        <p>휴장·조기 마감은 앱이 세션 판단에 쓰는 거래소 일정(국내 2026년, 미국 2026~2027년)이고, 만기일은 거래소의 일반 규칙으로 계산한 예상 일정입니다.</p>
      </InfoTip></h2>
      <div className="periods" role="group" aria-label="보기 방식">
        {([['calendar', '달력'], ['list', '목록']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>)}
      </div>
    </div>
    <div className="trade-calendar-head">
      <button type="button" className="icon-button" aria-label="이전 달" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft size={18} aria-hidden="true" /></button>
      <strong aria-live="polite">{month.replace('-', '년 ')}월</strong>
      <button type="button" className="icon-button" aria-label="다음 달" onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight size={18} aria-hidden="true" /></button>
      <button type="button" className="button button-sm" onClick={() => { setMonth(today.slice(0, 7)); setPicked(today) }}>오늘</button>
      {next && <button type="button" className="button button-sm" title={next.title} onClick={() => { setMonth(next.date.slice(0, 7)); setPicked(next.date) }}>다음 주요 일정</button>}
    </div>
    <div className="market-calendar-filters">
      <div className="periods" role="group" aria-label="시장 구분">
        {([['ALL', '전체'], ['KR', '국내'], ['US', '미국']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={market === id} onClick={() => setMarket(id)}>{label}</button>)}
      </div>
      <div className="periods market-calendar-categories" role="group" aria-label="일정 분류">
        {([['all', '전체'], ...offered] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={category === id} onClick={() => setCategory(id)}>{label}</button>)}
      </div>
      <select className="market-calendar-select" aria-label="일정 분류" value={category} onChange={event => setCategory(event.target.value as CategoryFilter)}>
        <option value="all">모든 분류</option>
        {offered.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </div>
    {failed && <p className="data-message" data-state="info" role="status">{schedule ? '발표 일정 갱신에 실패해 이전 일정을 표시합니다.' : '경제지표 발표 일정을 불러오지 못했습니다. 휴장·만기 일정만 표시합니다.'}</p>}
    {!failed && down.length > 0 && <p className="data-message" data-state="info" role="status">{down.map(source => source.name + (source.status === 'stale' ? ' 갱신 지연' : ' 조회 실패')).join(' · ')}</p>}
    {view === 'calendar' && <div className="trade-calendar">
      {weekdays.map(label => <span key={label} className="trade-calendar-weekday" aria-hidden="true">{label}</span>)}
      {monthCells(month).map((date, index) => {
        if (!date) return <span key={'pad' + index} aria-hidden="true" />
        const day = entries.filter(entry => entry.date === date)
        return <button key={date} type="button" className="trade-calendar-day" data-today={date === today || undefined} aria-pressed={selected === date}
          aria-label={date + (day.length ? ' · ' + day.map(entry => entry.title).join(', ') : ' · 일정 없음')} onClick={() => setPicked(selected === date ? null : date)}>
          {Number(date.slice(8))}<span className="market-calendar-dots" aria-hidden="true">{[...new Set(day.map(entry => entry.dot))].map(item => <i key={item} data-kind={item} />)}</span>
        </button>
      })}
    </div>}
    {missing.length > 0 && <p className="data-message" data-state="info" role="status">{year}년 {missing.map(code => code === 'KR' ? '국내' : '미국').join('·')} 거래 일정은 아직 확보되지 않았습니다.</p>}
    <h3>{selected ? selected + ' 일정' : month === today.slice(0, 7) ? '이번 달 일정' : `${Number(month.slice(5))}월 일정`}</h3>
    <EntryList today={today} entries={selected ? entries.filter(entry => entry.date === selected) : entries} empty={selected ? '선택한 날짜에 표시할 일정이 없습니다.' : '이 달에 표시할 일정이 없습니다.'} />
  </section>
}
