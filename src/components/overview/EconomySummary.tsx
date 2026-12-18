import { useEffect, useState } from 'react'
import { ArrowUpRight, ArrowLeftRight } from 'lucide-react'
import { latestRate, useFxLatest, type Currency } from '../../services/fxRates'
import { financialRate } from '../../services/financialNumbers'
import { href } from '../../services/routes'
import { DataSourceInfo } from '../InfoTip'
import { YieldTable } from '../economy/YieldTable'
import { useSchedule, useYields } from '../../services/economicData'
import { dDay, fromSchedule, kstParts, upcomingMajor } from '../../services/economicSchedule'
import { kstStamp } from '../../services/tossMarket'
import { formatReferencePrice, useReferenceQuotes } from '../../services/referenceQuotes'

const weekdays = ['일', '월', '화', '수', '목', '금', '토']
/** Seven Korean calendar days from today with a mark on days that have a scheduled release; reads the schedule already loaded above. */
function weekDays(today: string, events: readonly { localDate: string; at: string | null }[]) {
  const base = Date.parse(today + 'T00:00:00Z')
  const dated = new Set(events.map(event => event.at ? kstParts(event.at).date : event.localDate))
  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(base + index * 86_400_000)
    const date = day.toISOString().slice(0, 10)
    return { date, label: weekdays[day.getUTCDay()], day: day.getUTCDate(), busy: dated.has(date) }
  })
}

const referenceMaxAgeMs = 10 * 60_000
const pairs: readonly [Currency, string, number][] = [['USD', '달러 USD', 1], ['JPY', '엔 100 JPY', 100], ['EUR', '유로 EUR', 1]]

/** Reference rates, US Treasury yields and the next major releases; series and the full calendar stay on the economy page. */
export function EconomySummary({ revision, live }: { revision: number; live: boolean }) {
  const latest = useFxLatest(revision, live)
  const yields = useYields(live, revision)
  const schedule = useSchedule(live, revision)
  const quotes = useReferenceQuotes(revision, live)
  // The age limit is judged at render time, so a screen left untouched re-renders when the oldest group reaches it.
  const [, expire] = useState(0)
  const oldest = (quotes?.data ?? []).flatMap(group => group.collectedAt ? [Date.parse(group.collectedAt)] : []).filter(at => Date.now() - at < referenceMaxAgeMs).sort()[0]
  useEffect(() => {
    if (oldest === undefined) return
    const timer = window.setTimeout(() => expire(count => count + 1), Math.max(1000, oldest + referenceMaxAgeMs - Date.now() + 500))
    return () => window.clearTimeout(timer)
  }, [oldest])
  // A kept answer is not kept for ever: a group older than the server's own limit is dropped, a failed refresh marks the rest as late.
  const reference = (quotes?.data ?? []).filter(group => group.rows.length > 0 && group.collectedAt !== null && Date.now() - Date.parse(group.collectedAt) < referenceMaxAgeMs)
    .map(group => quotes?.refreshFailed ? { ...group, status: 'stale' as const } : group)
  const rows = pairs.map(([base, label, unit]) => ({ base, label, unit, value: latestRate(latest?.data, base, 'KRW') }))
  const date = rows.find(row => row.value?.observationDate)?.value?.observationDate
  const delayed = latest?.refreshFailed || latest?.data?.refreshError
  const today = kstParts(Date.now()).date
  const [picked, pick] = useState<string | null>(null)
  const dayEntries = picked && schedule?.data ? schedule.data.events.map(fromSchedule).filter(entry => entry.date === picked) : null
  const upcoming = dayEntries ?? (schedule?.data ? upcomingMajor(schedule.data.events, Date.now(), 3) : [])
  return <section className="panel economy-summary" aria-labelledby="economy-summary-title">
    <header className="side-card-head">
      <h2 id="economy-summary-title"><ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" />경제·환율{live && (date || yields?.data || reference.length > 0) && <DataSourceInfo label="경제·환율 데이터 기준">
        {date && <p><strong>환율</strong> ECB 기준환율 · 기준일 {date}</p>}
        {reference.map(group => <p key={group.id}><strong>{group.label}</strong> {group.source}{group.id === 'offHours' ? ' · 장외 참고 가격, 체결·평가·신호에는 쓰지 않음' : ''}{group.id === 'metals' ? ' · 1트로이온스 기준 현물' : ''} · 가격 기준 {kstStamp(group.rows.map(row => row.observedAt).sort().at(-1) ?? group.collectedAt ?? '')} · 서버 조회 {group.collectedAt ? kstStamp(group.collectedAt) : '미확인'}{group.status === 'stale' ? ' · 갱신 지연' : ''}</p>)}
        {yields?.data && <p><strong>미국채 금리</strong> {yields.data.source.name} 일일 고시 · {yields.data.rows.map(row => `${row.id.replace('Y', '년')} ${row.date ?? '미확인'}`).join(', ')} · 서버 조회 {kstStamp(yields.data.collectedAt)} · 변동은 전 영업일 대비 bp(0.01%p)</p>}
      </DataSourceInfo>}</h2>
      <a className="text-link" href={href('economy')}>더 보기<ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" /></a>
    </header>
    {!live ? <p className="side-empty">실제 환율이 연결된 환경에서 제공합니다.</p>
      : !latest ? <p className="side-empty" role="status">환율을 불러오는 중입니다.</p>
        : !date ? <p className="side-empty" role="status">확인된 환율이 없습니다.</p>
          : <>
            <dl className="economy-rates">{rows.map(row => <div key={row.base}><dt>{row.label}</dt>
              <dd className="num">{row.value?.rate == null ? '—' : financialRate(row.value.rate * row.unit, 'KRW') + '원'}</dd></div>)}</dl>
            {delayed && <p className="heatmap-meta" role="status">환율 갱신 지연 · {date} 값</p>}
          </>}
    {reference.map(group => <dl className="economy-rates" key={group.id}>{group.rows.map(row => <div key={row.symbol}><dt>{row.name}{group.id === 'offHours' ? ' (장외 참고)' : ''}</dt>
      <dd className="num">{formatReferencePrice(row)}</dd></div>)}</dl>)}
    {reference.some(group => group.status === 'stale') && <p className="heatmap-meta" role="status">참고 시세 갱신 지연</p>}
    {live && <YieldTable result={yields} />}
    {schedule?.data && <ol className="week-strip" aria-label="이번 주 경제 일정">{weekDays(today, schedule.data.events).map(item =>
      <li key={item.date} aria-current={item.date === today ? 'date' : undefined} data-busy={item.busy || undefined} data-picked={item.date === picked || undefined}>
        <button type="button" aria-pressed={item.date === picked} disabled={!item.busy} onClick={() => pick(item.date === picked ? null : item.date)}
          aria-label={`${item.date.slice(5)} ${item.busy ? '일정 보기' : '일정 없음'}`}>
          <span>{item.label}</span><b className="num">{item.day}</b>{item.busy && <i aria-hidden="true" />}</button></li>)}</ol>}
    {upcoming.length > 0 && <div className="economy-upcoming">
      <h3>{dayEntries ? picked!.slice(5) + ' 일정' : '다가오는 주요 일정'}</h3>
      <ul>{upcoming.map(entry => <li key={entry.date + entry.title}>
        <time dateTime={entry.date} className="num">{entry.date.slice(5)}</time>
        <span className="num muted">{entry.time.endsWith('KST') ? entry.time : '시각 미확정'}</span>
        <a href={href('economy')}>{entry.title}</a>
        <b className="num">{dDay(entry.date, today)}</b>
      </li>)}</ul>
    </div>}
  </section>
}
