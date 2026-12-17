import { useMemo, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { InfoTip } from '../InfoTip'
import { coveredYears, eventKinds, monthEvents, type MarketEvent } from '../../services/marketEvents'
import { monthCells, shiftMonth } from '../../services/realizedCalendar'

const kstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
const weekdays = ['일', '월', '화', '수', '목', '금', '토']
type MarketFilter = 'ALL' | 'KR' | 'US'
type KindFilter = 'all' | MarketEvent['kind']

function EventList({ events, empty }: { events: MarketEvent[]; empty: string }) {
  if (!events.length) return <p className="state" role="status">{empty}</p>
  return <ul className="market-calendar-list">{events.map(event => <li key={event.date + event.market + event.title} data-kind={event.kind}>
    <span className="market-calendar-when"><time dateTime={event.date}>{event.date.slice(5)}</time><small>{event.time}</small></span>
    <span className="market-calendar-what"><strong>{event.title}</strong>
      <small>{event.market === 'KR' ? '한국' : '미국'} · 중요도 {event.importance} · {event.certainty === 'confirmed' ? '확정' : '예상'} · {event.source}</small></span>
  </li>)}</ul>
}

/** Month view of the market dates this app can state from data it already keeps. Makes no request. */
export function MarketCalendar() {
  const today = kstToday()
  const [month, setMonth] = useState(today.slice(0, 7))
  const [picked, setPicked] = useState<string | null>(null)
  const [market, setMarket] = useState<MarketFilter>('ALL')
  const [kind, setKind] = useState<KindFilter>('all')
  const events = useMemo(() => monthEvents(month).filter(event => (market === 'ALL' || event.market === market) && (kind === 'all' || event.kind === kind)), [month, market, kind])
  const selected = picked?.startsWith(month) ? picked : null
  const year = month.slice(0, 4)
  const missing = (['KR', 'US'] as const).filter(code => (market === 'ALL' || market === code) && !coveredYears[code].includes(year))
  return <section className="panel market-calendar" aria-labelledby="market-calendar-title">
    <div className="panel-heading"><h2 id="market-calendar-title" className="with-info"><CalendarDays size={17} aria-hidden="true" /> 경제 일정
      <InfoTip label="일정 데이터 기준">
        <p>휴장·조기 마감은 앱이 세션 판단에 쓰는 거래소 일정(국내 2026년, 미국 2026~2027년)입니다.</p>
        <p>만기일은 거래소의 일반 규칙으로 계산한 예상 일정입니다. 중요도는 휴장과 분기 동시 만기를 높음, 나머지를 보통으로 둡니다.</p>
        <p>경제지표 발표일, 기업 실적, IPO, 정책 일정은 연결된 제공처가 없어 표시하지 않습니다. 시각은 KST 기준입니다.</p>
      </InfoTip></h2></div>
    <p className="price-note">휴장·조기 마감과 옵션·선물 만기만 표시합니다. 경제지표 발표일·실적·IPO는 포함하지 않습니다.</p>
    <div className="trade-calendar-head">
      <button type="button" className="icon-button" aria-label="이전 달" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft size={18} aria-hidden="true" /></button>
      <strong aria-live="polite">{month.replace('-', '년 ')}월</strong>
      <button type="button" className="icon-button" aria-label="다음 달" onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight size={18} aria-hidden="true" /></button>
      <button type="button" className="button button-sm" onClick={() => { setMonth(today.slice(0, 7)); setPicked(today) }}>오늘</button>
    </div>
    <div className="market-calendar-filters">
      <div className="periods" role="group" aria-label="시장 구분">
        {([['ALL', '전체'], ['KR', '국내'], ['US', '미국']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={market === id} onClick={() => setMarket(id)}>{label}</button>)}
      </div>
      <div className="periods" role="group" aria-label="일정 유형">
        {([['all', '모든 유형'], ...eventKinds] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)}>{label}</button>)}
      </div>
    </div>
    <div className="trade-calendar">
      {weekdays.map(label => <span key={label} className="trade-calendar-weekday" aria-hidden="true">{label}</span>)}
      {monthCells(month).map((date, index) => {
        if (!date) return <span key={'pad' + index} aria-hidden="true" />
        const day = events.filter(event => event.date === date)
        return <button key={date} type="button" className="trade-calendar-day" data-today={date === today || undefined} aria-pressed={selected === date}
          aria-label={date + (day.length ? ' · ' + day.map(event => event.title).join(', ') : ' · 일정 없음')} onClick={() => setPicked(selected === date ? null : date)}>
          {Number(date.slice(8))}<span className="market-calendar-dots" aria-hidden="true">{[...new Set(day.map(event => event.kind))].map(item => <i key={item} data-kind={item} />)}</span>
        </button>
      })}
    </div>
    {missing.length > 0 && <p className="data-message" data-state="info" role="status">{year}년 {missing.map(code => code === 'KR' ? '국내' : '미국').join('·')} 거래 일정은 아직 확보되지 않았습니다.</p>}
    <h3>{selected ? selected + ' 일정' : '이번 달 일정'}</h3>
    <EventList events={selected ? events.filter(event => event.date === selected) : events} empty={selected ? '선택한 날짜에 표시할 일정이 없습니다.' : '이 달에 표시할 일정이 없습니다.'} />
  </section>
}
