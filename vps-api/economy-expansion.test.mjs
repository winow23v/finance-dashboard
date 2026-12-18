import test from 'node:test'
import assert from 'node:assert/strict'
import { createEconomicCalendarProvider, newYorkInstant, parseAuctions, parseBea, parseBok, parseCensus, parseFedFeed, parseFomcCalendar } from './economic-calendar-provider.mjs'
import { createTreasuryYieldProvider, parseYieldCsv, summarizeYields } from './treasury-yield-provider.mjs'
import { configureMemberFredGroups, createFredGroupsProvider, normalizeSeries, fredGroups } from './fred-groups-provider.mjs'
import { buildApp } from './server.mjs'

test('New York wall clock follows daylight saving', () => {
  assert.equal(newYorkInstant('2026-07-15', 8, 30).toISOString(), '2026-07-15T12:30:00.000Z')
  assert.equal(newYorkInstant('2026-12-15', 8, 30).toISOString(), '2026-12-15T13:30:00.000Z')
  assert.equal(newYorkInstant('2027-03-15', 14, 0).toISOString(), '2027-03-15T18:00:00.000Z')
})

const bea = JSON.stringify({
  'Gross Domestic Product': { release_dates: ['2026-12-23T13:30:00+00:00', '2026-12-23T13:30:00+00:00'] },
  'Personal Income and Outlays': { release_dates: ['2027-06-25T12:30:00+00:00'] },
})
const censusRow = (name, key, clock, period) => `<tr height="20"> <td height="20"><a href="/x">${name}</a></td> <td sorttable_customkey="${key}">January 15, 2027</td> <td>${clock}</td> <td>${period}</td> <td class="hiden">A</td> </tr>`
const fomc = `<h4><a id="1">2027 FOMC Meetings</a></h4>
  <div class="fomc-meeting__month col"><strong>January</strong></div> <div class="fomc-meeting__date col">26-27</div>
  <div class="fomc-meeting__month col"><strong>Apr/May</strong></div> <div class="fomc-meeting__date col">30-1*</div>
  <div class="fomc-meeting__month col"><strong>August</strong></div> <div class="fomc-meeting__date col">22 (notation vote)</div>`
const feed = JSON.stringify({ events: [
  { type: 'FOMC', title: 'FOMC Meeting', month: '2026-12', days: '9', time: '2:00 p.m.' },
  { type: 'FOMC', title: 'FOMC Minutes', month: '2026-12', days: '30', time: '2:00 p.m.' },
  { type: 'FOMC', title: 'FOMC Press Conference', month: '2026-12', days: '9', time: '2:30 p.m.' },
  { type: 'Speeches', title: 'Speech', month: '2026-12', days: '10' },
] })
const bok = '<h2>통화정책방향 결정회의</h2><th scope="row">01월 15일(목)</th><th scope="row">04월 10일(금)</th>'

test('schedule parsers keep only listed dates, and a time only where one is published', () => {
  assert.deepEqual(parseBea(bea).map(row => [row.category, row.localDate, row.at]), [
    ['growth', '2026-12-23', '2026-12-23T13:30:00.000Z'], ['price', '2027-06-25', '2027-06-25T12:30:00.000Z'],
  ])
  const census = parseCensus(censusRow('Advance Monthly Sales for Retail and Food Services', '202701150830', '8:30 AM', 'December 2026')
    + censusRow('New Residential Construction (Housing Starts)', '202701200000', '', 'December 2026') + censusRow('Business Formation Statistics', '202701131000', '10:00 AM', 'December 2026')
    + censusRow('New Residential Sales', '202701271000', '10:00 AM', 'December 2026') + censusRow("Full Report - Manufacturers' Shipments, Inventories and\n Orders", '202701050000', '', 'November 2026')
    + censusRow('Construction Spending (Construction Put in\n Place)', '202701040000', '', 'November 2026'))
  assert.deepEqual(census.map(row => [row.title, row.localDate, row.at]), [
    ['미국 소매판매', '2027-01-15', '2027-01-15T13:30:00.000Z'], ['미국 주택착공·건축허가', '2027-01-20', null],
    ['미국 신규주택판매', '2027-01-27', '2027-01-27T15:00:00.000Z'], ['미국 공장주문 (확정)', '2027-01-05', null], ['미국 건설지출', '2027-01-04', null],
  ])
  const withTrade = JSON.parse(bea)
  withTrade['U.S. International Trade in Goods and Services'] = { release_dates: ['2027-01-06T13:30:00Z'] }
  assert.deepEqual(parseBea(JSON.stringify(withTrade)).filter(row => row.title === '미국 무역수지').map(row => [row.localDate, row.at]), [['2027-01-06', '2027-01-06T13:30:00.000Z']])
  assert.deepEqual(parseFomcCalendar(fomc).map(row => [row.localDate, row.at]), [['2027-01-27', null], ['2027-05-01', null]])
  assert.deepEqual(parseFedFeed(feed).map(row => [row.title, row.at]), [
    ['FOMC 금리 결정', '2026-12-09T19:00:00.000Z'], ['FOMC 의사록 공개', '2026-12-30T19:00:00.000Z'],
  ])
  const auctions = parseAuctions(JSON.stringify([
    { competitiveAuctionCloseDate: '2026-12-22T00:00:00', type: 'Note', securityTerm: '2-Year' },
    { competitiveAuctionCloseDate: '2026-12-22T00:00:00', type: 'Note', securityTerm: '2-Year' },
    { competitiveAuctionCloseDate: '2026-12-22T00:00:00', type: 'Bill', securityTerm: '4-Week' },
  ]))
  assert.deepEqual(auctions.map(row => [row.title, row.at]), [['미국채 입찰 · 2년 중기채', null]])
  assert.deepEqual(parseBok(bok, 2026).map(row => row.localDate), ['2026-01-15', '2026-04-10'])
  // The same table read as another year has the wrong weekdays.
  assert.throws(() => parseBok(bok, 2027))
})

test('calendar: cached, single-flight, keeps the last answer on failure and reports a moved date', async () => {
  let now = Date.parse('2026-12-17T00:00:00Z'), calls = 0, down = false, retail = '202701150830'
  const fetchImpl = async url => {
    calls++
    if (down) throw new Error('offline')
    const href = String(url)
    const body = href.includes('bea.gov') ? bea : href.includes('census.gov') ? censusRow('Advance Monthly Sales for Retail and Food Services', retail, '8:30 AM', 'December 2026')
      : href.includes('calendar.json') ? feed : href.includes('federalreserve') ? fomc
        : href.includes('treasurydirect') ? JSON.stringify([{ competitiveAuctionCloseDate: '2026-12-22T00:00:00', type: 'Note', securityTerm: '2-Year' }])
          : href.includes('pYear=2026') ? bok : '<h2>통화정책방향 결정회의</h2>'
    return new Response(body)
  }
  const read = createEconomicCalendarProvider({ fetchImpl, clock: () => now })
  const [first] = await Promise.all([read(), read()])
  assert.equal(calls, 8)
  assert.ok(first.sources.every(source => source.status === 'ok'))
  await read()
  assert.equal(calls, 8, 'inside the cache window nothing is fetched')

  now += 7 * 3_600_000
  retail = '202701180830'
  await read()
  await new Promise(resolve => setTimeout(resolve, 30))
  const moved = (await read()).events.find(row => row.title === '미국 소매판매')
  assert.equal(moved.localDate, '2027-01-18')
  assert.equal(moved.previousDate, '2027-01-15')
  assert.equal(moved.key, undefined)

  now += 7 * 3_600_000
  down = true
  await read()
  await new Promise(resolve => setTimeout(resolve, 30))
  const stale = await read()
  assert.ok(stale.sources.every(source => source.status === 'stale'))
  assert.ok(stale.events.length > 0)
  const failedAt = calls
  await read()
  assert.equal(calls, failedAt, 'a failure is not retried before the back-off ends')
})

const csv = `Date,"1 Mo","2 Yr","10 Yr","30 Yr"
12/16/2026,4.30,4.71,4.90,5.30
12/15/2026,4.30,4.67,4.84,N/A
12/14/2026,4.30,4.70,4.86,5.35`

test('yield change is the basis-point difference from that tenor\'s previous published day', () => {
  assert.deepEqual(summarizeYields(parseYieldCsv(csv)), [
    { id: '2Y', value: 4.71, date: '2026-12-16', previousDate: '2026-12-15', changeBp: 4 },
    { id: '10Y', value: 4.9, date: '2026-12-16', previousDate: '2026-12-15', changeBp: 6 },
    { id: '30Y', value: 5.3, date: '2026-12-16', previousDate: '2026-12-14', changeBp: -5 },
  ])
})

test('yields: January reads last year too; a failed refresh keeps the last publication', async () => {
  let now = Date.parse('2027-01-04T23:00:00Z'), down = false
  const urls = []
  const read = createTreasuryYieldProvider({ clock: () => now, fetchImpl: async url => {
    urls.push(String(url))
    if (down) throw new Error('offline')
    return new Response(String(url).includes('/2027/') ? 'Date,"2 Yr","10 Yr","30 Yr"\n01/04/2027,4.6,4.8,5.2' : 'Date,"2 Yr","10 Yr","30 Yr"\n12/31/2026,4.5,4.7,5.1')
  } })
  assert.equal((await read()).rows[1].previousDate, '2026-12-31')
  assert.equal(urls.length, 2)
  now += 2 * 3_600_000
  down = true
  await read()
  await new Promise(resolve => setTimeout(resolve, 20))
  const kept = await read()
  assert.equal(kept.refreshFailed, true)
  assert.equal(kept.rows[1].value, 4.8)
})

test('yields: last year\'s file never stands in for a failed read of this year\'s', async () => {
  let now = Date.parse('2026-12-17T12:00:00Z'), down = false
  const read = createTreasuryYieldProvider({ clock: () => now, fetchImpl: async url => {
    if (!String(url).includes('/2026/')) return new Response('Date,"2 Yr","10 Yr","30 Yr"\n12/31/2025,3.5,4.1,4.8')
    if (down) throw new Error('offline')
    return new Response(csv)
  } })
  assert.equal((await read()).rows[1].date, '2026-12-16')
  now += 2 * 3_600_000
  down = true
  await read()
  await new Promise(resolve => setTimeout(resolve, 20))
  const kept = await read()
  assert.equal(kept.rows[1].date, '2026-12-16')
  assert.equal(kept.refreshFailed, true)
})

test('FRED groups: dollar scale comes from the published units and an unknown one is refused', () => {
  const walcl = fredGroups.liquidity[0]
  const meta = units => ({ seriess: [{ id: 'WALCL', frequency_short: 'W', units }] })
  const rows = { observations: [{ date: '2026-12-09', value: '6600000' }, { date: '2026-12-02', value: '6610000' }] }
  const row = normalizeSeries(walcl, meta('Millions of U.S. Dollars'), rows)
  assert.equal(row.value, 6600)
  assert.equal(row.change, -10)
  assert.equal(row.unit, '십억 달러')
  assert.throws(() => normalizeSeries(walcl, meta('Dollars'), rows))
})

test('FRED groups: one load per group inside the cache window; no older values after a failure', async () => {
  let now = 0, calls = 0, down = false
  const read = createFredGroupsProvider({ clock: () => now, apiKey: () => 'k', fetchImpl: async url => {
    calls++
    if (down) return new Response('', { status: 500 })
    const id = url.searchParams.get('series_id')
    return Response.json(url.pathname.endsWith('/observations') ? { observations: [{ date: '2026-12-15', value: '1.5' }] }
      : { seriess: [{ id, frequency_short: 'D', units: 'Percent' }] })
  } })
  await Promise.all([read('rates'), read('rates')])
  assert.equal(calls, 4)
  now = 6 * 60_000
  down = true
  await assert.rejects(read('rates'))
  const after = calls
  await assert.rejects(read('rates'))
  assert.equal(calls, after)
  assert.equal(configureMemberFredGroups({ configuredSeries: 'UNRATE' }), undefined)
})

test('the new economy routes are member-only', async t => {
  let calls = 0
  const load = async () => { calls++; return {} }
  const membership = { verify: async () => null, read: async () => null, isAdmin: () => false }
  const app = await buildApp({ membership, economicCalendar: load, treasuryYields: load, memberFred: load, memberFredGroups: load, logger: false })
  t.after(() => app.close())
  for (const url of ['/api/v1/economy/calendar', '/api/v1/economy/treasury-yields', '/api/v1/economy/indicators/rates']) {
    assert.equal((await app.inject(url)).statusCode, 401, url)
  }
  assert.equal(calls, 0)
})
