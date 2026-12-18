// Release and meeting dates read from the publishing agencies' own schedules. A date that is not in one of these documents
// is never produced here; a time is given only when the source states one.
//
// Each source is cached on its own and refreshed at most every `ttlMs`. A failed refresh keeps the last good answer and is
// not retried before `retryMs`, so a broken page costs one request per quarter hour however many people open the screen.
// BLS is not read: its site refuses automated clients.
import { isDay, ProviderError } from './public-provider.mjs'

const userAgent = 'Mozilla/5.0 (compatible; calendar-client/1.0)'
const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const pad = value => String(value).padStart(2, '0')
const invalid = () => new ProviderError(502, 'INVALID_PROVIDER_RESPONSE')

const zoned = (zone, at) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).formatToParts(at).map(part => [part.type, part.value]))

/** The instant of a New York wall-clock time, daylight saving included. */
export function newYorkInstant(date, hour, minute) {
  for (const offset of [4, 5]) {
    const at = new Date(Date.parse(`${date}T${pad(hour)}:${pad(minute)}:00Z`) + offset * 3_600_000)
    const part = zoned('America/New_York', at)
    if (`${part.year}-${part.month}-${part.day}` === date && Number(part.hour) === hour) return at
  }
  return null
}

function event(source, { market, category, title, major = false, localDate, at = null, key }) {
  return { source, market, category, title, major, localDate, at: at ? at.toISOString() : null, ...(key && { key: source + '|' + key }) }
}

const beaReleases = {
  'Gross Domestic Product': { category: 'growth', title: '미국 GDP' },
  'Personal Income and Outlays': { category: 'price', title: '미국 PCE·근원 PCE (개인소득·소비)' },
  // Added later than the two above: an absent entry is skipped, so an older or trimmed file still reads.
  'U.S. International Trade in Goods and Services': { category: 'growth', title: '미국 무역수지', optional: true },
}
export function parseBea(text) {
  const document = JSON.parse(text)
  const events = []
  for (const [name, { optional, ...release }] of Object.entries(beaReleases)) {
    const dates = document?.[name]?.release_dates
    if (!Array.isArray(dates)) { if (optional) continue; throw invalid() }
    for (const value of new Set(dates)) {
      const at = new Date(value)
      if (typeof value !== 'string' || !Number.isFinite(+at)) throw invalid()
      const part = zoned('America/New_York', at)
      events.push(event('bea', { market: 'US', ...release, major: true, at, localDate: `${part.year}-${part.month}-${part.day}` }))
    }
  }
  if (!events.length) throw invalid()
  return events
}

const censusReleases = [
  { match: /^Advance Monthly Sales for Retail and Food Services/, title: '미국 소매판매', major: true },
  { match: /^New Residential Construction/, title: '미국 주택착공·건축허가' },
  { match: /^Advance Report on Durable Goods/, title: '미국 내구재 주문 (속보)' },
  { match: /^New Residential Sales/, title: '미국 신규주택판매' },
  { match: /^Full Report - Manufacturers'/, title: '미국 공장주문 (확정)' },
  { match: /^Construction Spending/, title: '미국 건설지출' },
]
export function parseCensus(html) {
  const events = []
  const row = /<a [^>]*>([^<]+)<\/a>\s*<\/td>\s*<td[^>]*sorttable_customkey="(\d{8})(\d{4})"[^>]*>[^<]*<\/td>\s*<td[^>]*>([^<]*)<\/td>\s*<td[^>]*>([^<]*)<\/td>/g
  for (const [, name, day, , clock, period] of html.matchAll(row)) {
    const release = censusReleases.find(item => item.match.test(name.trim()))
    if (!release) continue
    const localDate = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`
    if (!isDay(localDate)) throw invalid()
    const time = /^\s*(\d{1,2}):(\d{2})\s*([AP])\.?M\.?\s*$/i.exec(clock)
    const at = time ? newYorkInstant(localDate, Number(time[1]) % 12 + (time[3].toUpperCase() === 'P' ? 12 : 0), Number(time[2])) : null
    events.push(event('census', { market: 'US', category: 'growth', title: release.title, major: !!release.major, localDate, at,
      key: period.trim() ? release.title + '|' + period.trim() : undefined }))
  }
  return events
}

export function parseFomcCalendar(html) {
  const events = []
  const sections = html.split(/(?=<a id="\d+">\d{4} FOMC Meetings<\/a>)/)
  for (const section of sections) {
    const year = /^<a id="\d+">(\d{4}) FOMC Meetings/.exec(section)?.[1]
    if (!year) continue
    const row = /fomc-meeting__month[^>]*>\s*<strong>([^<]+)<\/strong>\s*<\/div>\s*<div class="[^"]*fomc-meeting__date[^"]*">([^<]+)<\/div>/g
    for (const [, monthText, dayText] of section.matchAll(row)) {
      // "27-28", "16-17*", "30-1" under "Apr/May". Unscheduled entries and notation votes are not meetings to wait for.
      const days = /^\s*(\d{1,2})(?:\s*-\s*(\d{1,2}))?\*?\s*$/.exec(dayText)
      if (!days) continue
      const names = monthText.trim().toLowerCase().split('/')
      const last = names.at(-1)
      const month = months.findIndex(name => name === last || name.slice(0, 3) === last) + 1
      const localDate = `${year}-${pad(month)}-${pad(Number(days[2] ?? days[1]))}`
      if (!month || !isDay(localDate)) throw invalid()
      events.push(event('fed', { market: 'US', category: 'policy', title: 'FOMC 금리 결정', major: true, localDate }))
    }
  }
  if (!events.length) throw invalid()
  return events
}

/** Times for the meetings and the minutes dates, from the Board's calendar feed. */
export function parseFedFeed(text) {
  const document = JSON.parse(text.replace(/^\uFEFF/, ''))
  if (!Array.isArray(document?.events)) throw invalid()
  const events = []
  for (const row of document.events) {
    if (row?.type !== 'FOMC') continue
    const title = row.title === 'FOMC Meeting' ? 'FOMC 금리 결정' : row.title === 'FOMC Minutes' ? 'FOMC 의사록 공개' : null
    const day = String(row.days ?? '').match(/\d{1,2}/g)?.at(-1)
    if (!title || !day || !/^\d{4}-\d{2}$/.test(row.month ?? '')) continue
    const localDate = `${row.month}-${pad(day)}`
    if (!isDay(localDate)) continue
    const time = /^\s*(\d{1,2}):(\d{2})\s*([ap])\.?m\.?\s*$/i.exec(row.time ?? '')
    const at = time ? newYorkInstant(localDate, Number(time[1]) % 12 + (time[3].toLowerCase() === 'p' ? 12 : 0), Number(time[2])) : null
    events.push(event('fed', { market: 'US', category: 'policy', title, major: title === 'FOMC 금리 결정', localDate, at }))
  }
  return events
}

const securityNames = { Note: '중기채', Bond: '장기채', TIPS: '물가연동채', FRN: '변동금리채' }
function termLabel(term) {
  return String(term).replace(/(\d+)-Year/g, '$1년').replace(/(\d+)-Month/g, '$1개월').replace(/(\d+)-Week/g, '$1주')
}
export function parseAuctions(text) {
  const rows = JSON.parse(text)
  if (!Array.isArray(rows) || !rows.length) throw invalid()
  const events = new Map()
  for (const row of rows) {
    const localDate = String(row?.competitiveAuctionCloseDate ?? '').slice(0, 10)
    const type = row?.type
    if (!isDay(localDate) || typeof type !== 'string' || typeof row.securityTerm !== 'string') throw invalid()
    // Bills are auctioned several times a week and would bury everything else.
    if (/bill|cmb/i.test(type)) continue
    const title = `미국채 입찰 · ${termLabel(row.securityTerm)} ${securityNames[type] ?? type}`
    events.set(localDate + title, event('treasury', { market: 'US', category: 'treasury', title, localDate }))
  }
  return [...events.values()]
}

export function parseBok(html, year) {
  if (!html.includes('통화정책방향 결정회의')) throw invalid()
  const events = []
  let ordinal = 0
  for (const [, month, day, weekday] of html.matchAll(/<th scope="row">\s*(\d{2})월\s*(\d{2})일\s*\(([일월화수목금토])\)\s*<\/th>/g)) {
    const localDate = `${year}-${month}-${day}`
    // The weekday printed beside the date is the check that the year being read is the year that was asked for.
    if (!isDay(localDate) || '일월화수목금토'[new Date(localDate + 'T00:00:00Z').getUTCDay()] !== weekday) throw invalid()
    events.push(event('bok', { market: 'KR', category: 'policy', title: '금통위 기준금리 결정', major: true, localDate, key: `${year}|${++ordinal}` }))
  }
  return events
}

const censusUrl = 'https://www.census.gov/economic-indicators/calendar-listview'
const sources = {
  bea: { name: 'U.S. Bureau of Economic Analysis', url: 'https://www.bea.gov/news/schedule',
    load: async get => parseBea(await get('https://apps.bea.gov/API/signup/release_dates.json')) },
  census: { name: 'U.S. Census Bureau', url: censusUrl + '.html',
    load: async (get, year) => {
      // The unsuffixed page moves to the next year before this one is over, so this year's page is read as well.
      const pages = await Promise.allSettled([get(censusUrl + '.html'), get(`${censusUrl}-${year}.html`)])
      const events = new Map()
      for (const page of pages) if (page.status === 'fulfilled') {
        for (const item of parseCensus(page.value)) events.set(item.localDate + item.title, item)
      }
      if (!events.size) throw invalid()
      return [...events.values()]
    } },
  fed: { name: 'Board of Governors of the Federal Reserve System', url: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
    load: async get => {
      const [page, feed] = await Promise.all([get('https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm'),
        get('https://www.federalreserve.gov/json/calendar.json')])
      const events = new Map(parseFomcCalendar(page).map(item => [item.localDate + item.title, item]))
      for (const item of parseFedFeed(feed)) events.set(item.localDate + item.title, item)
      return [...events.values()]
    } },
  treasury: { name: 'U.S. Treasury (TreasuryDirect)', url: 'https://www.treasurydirect.gov/auctions/upcoming/',
    load: async get => parseAuctions(await get('https://www.treasurydirect.gov/TA_WS/securities/upcoming?format=json')) },
  bok: { name: '한국은행', url: 'https://www.bok.or.kr/portal/singl/crncyPolicyDrcMtg/listYear.do?mtgSe=A&menuNo=200755',
    load: async (get, year) => {
      const page = value => get(`https://www.bok.or.kr/portal/singl/crncyPolicyDrcMtg/listYear.do?mtgSe=A&menuNo=200755&pYear=${value}`)
      const [current, next] = await Promise.allSettled([page(year), page(year + 1)])
      if (current.status === 'rejected') throw current.reason
      const events = parseBok(current.value, year)
      // Next year's table is empty until the Bank publishes it.
      if (next.status === 'fulfilled') events.push(...parseBok(next.value, year + 1))
      if (!events.length) throw invalid()
      return events
    } },
}

async function readText(response, maxBytes) {
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {})
    throw new ProviderError(502, 'PROVIDER_UNAVAILABLE')
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxBytes) throw invalid()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

export function createEconomicCalendarProvider({
  fetchImpl = fetch, clock = Date.now, ttlMs = 6 * 3_600_000, retryMs = 15 * 60_000, timeoutMs = 8000, maxBytes = 3 * 1024 * 1024,
} = {}) {
  const get = async url => {
    try {
      return await readText(await fetchImpl(url, { headers: { 'User-Agent': userAgent }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }), maxBytes)
    } catch (error) {
      if (error instanceof ProviderError) throw error
      throw new ProviderError(502, 'PROVIDER_UNAVAILABLE')
    }
  }
  const state = new Map(Object.keys(sources).map(id => [id, { events: null, updatedAt: null, nextAt: 0, failed: false, pending: null, dates: new Map(), changed: new Map() }]))

  function refresh(id) {
    const entry = state.get(id)
    if (entry.pending || clock() < entry.nextAt) return entry.pending
    const year = Number(zoned('Asia/Seoul', new Date(clock())).year)
    entry.pending = sources[id].load(get, year).then(events => {
      for (const item of events) {
        if (!item.key) continue
        const known = entry.dates.get(item.key)
        if (known && known !== item.localDate) entry.changed.set(item.key, known)
        entry.dates.set(item.key, item.localDate)
      }
      Object.assign(entry, { events, updatedAt: new Date(clock()).toISOString(), nextAt: clock() + ttlMs, failed: false })
    }, () => {
      Object.assign(entry, { nextAt: clock() + retryMs, failed: true })
    }).finally(() => { entry.pending = null })
    return entry.pending
  }

  return async function economicCalendar() {
    // Only a source that has never answered is waited for; the others refresh behind the answer already held.
    const waits = []
    for (const [id, entry] of state) {
      const pending = refresh(id)
      if (pending && !entry.events) waits.push(pending)
    }
    await Promise.all(waits)
    const events = []
    const status = []
    for (const [id, entry] of state) {
      status.push({ id, name: sources[id].name, url: sources[id].url, updatedAt: entry.updatedAt,
        status: !entry.events ? 'unavailable' : entry.failed ? 'stale' : 'ok' })
      for (const { key, ...item } of entry.events ?? []) {
        const previousDate = key && entry.changed.get(key)
        events.push(previousDate ? { ...item, previousDate } : item)
      }
    }
    events.sort((a, b) => a.localDate.localeCompare(b.localDate) || a.title.localeCompare(b.title, 'ko'))
    return { events, sources: status }
  }
}
