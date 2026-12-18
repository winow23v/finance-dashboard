import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createKrxProvider } from './krx-provider.mjs'
import { createScreener } from './screener-provider.mjs'
import { bollinger, dayFigureDate, ema, evaluate, listView, overviewView, rsi, screenSymbol, signals, thresholds } from './signals-provider.mjs'
import { createUsMarketProvider } from './us-market-provider.mjs'
import { buildApp } from './server.mjs'

const day = i => new Date(Date.UTC(2025, 0, 1) + i * 86_400_000).toISOString().slice(0, 10)
// Bars from closes: open is the previous close, high and low are the two ends, volume 1000 unless given.
const bars = (closes, edit = () => ({})) => closes.map((close, i) => {
  const open = i ? closes[i - 1] : close
  return { date: day(i), open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 1000, ...edit(i) }
})
const flat = (length, value = 100) => Array(length).fill(value)
const line = (length, from, step) => Array.from({ length }, (_, i) => from + i * step)
const hit = (series, id, context) => evaluate(series, context).hits.find(item => item.id === id)
const state = (series, id, context) => hit(series, id, context)?.state
// The close that lands exactly `gap` away from EMA20 when appended to `closes`.
const atGap = (closes, gap) => {
  const alpha = 2 / (thresholds.emaShort + 1), previous = ema(closes, thresholds.emaShort).at(-1)
  return (1 + gap) * (1 - alpha) * previous / (1 - (1 + gap) * alpha)
}

test('indicators: EMA seed, Wilder RSI, population bands, and no look-ahead', () => {
  assert.deepEqual(ema([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4])
  // Wilder's smoothing: seed averages of the first two moves (+1, -1), then 1/2 weight.
  assert.deepEqual(rsi([10, 11, 10, 12], 2).map(value => value && Math.round(value * 100) / 100), [null, null, 50, 83.33])
  const band = bollinger([1, 3], 2, 2)[1]
  assert.deepEqual([band.middle, band.upper, band.lower], [2, 4, 0])
  const values = line(200, 100, 0.7).map((value, i) => value + (i % 7) * 3)
  for (const calculate of [v => ema(v, 20), v => rsi(v), v => bollinger(v)])
    assert.deepEqual(calculate(values.slice(0, 150)), calculate(values).slice(0, 150))
})

test('every signal is defined once with a guide, and the guide states the calculated thresholds', () => {
  assert.equal(signals.length, 17)
  assert.equal(new Set(signals.map(signal => signal.id)).size, 17)
  for (const signal of signals) for (const key of ['name', 'summary', 'formula', 'window', 'rule', 'metric', 'caution', 'category', 'states'])
    assert.ok(signal[key]?.length, signal.id + ' ' + key)
  const stated = { pullback: ['pullbackPercent', 'pullbackNearPercent'], uptrend: ['trendReturnDays', 'trendReturnPercent', 'trendNearPercent'],
    breakout: ['boxNearPercent', 'boxHoldSessions'], 'rsi-recovery': ['rsiOversold'], 'volume-up': ['turnoverUp'],
    'sideways-volume': ['sidewaysPercent', 'turnoverUp'], surge: ['surge', 'surgeNear'], 'strong-vs-index': ['relativePercent', 'relativeNearPercent'],
    'weak-vs-index': ['relativePercent'], 'flow-streak': ['flowStreak'] }
  for (const [id, keys] of Object.entries(stated)) {
    const signal = signals.find(item => item.id === id), text = signal.rule + signal.formula + signal.window
    for (const key of keys) assert.ok(text.includes(String(thresholds[key])), id + ' does not state ' + key)
  }
})

test('trend: pullback, rebound inside a downtrend, uptrend', () => {
  const rising = line(150, 100, 1)
  const pull = gap => state(bars([...rising, atGap(rising, gap)]), 'pullback')
  assert.ok(['confirmed', 'held'].includes(pull(0.019)))
  assert.ok(['confirmed', 'held'].includes(pull(-0.019)))
  assert.equal(pull(0.025), 'approach')
  assert.equal(pull(0.035), undefined)
  // Same gap in a falling series: EMA20 below EMA60.
  const falling = line(150, 400, -1)
  assert.equal(state(bars([...falling, atGap(falling, 0.01)]), 'pullback'), undefined)

  const turn = [...falling, 249, 252]
  assert.equal(state(bars(turn), 'downtrend-rebound'), 'confirmed')
  assert.equal(state(bars(falling), 'downtrend-rebound'), undefined)
  assert.equal(state(bars([...rising, 247, 250]), 'downtrend-rebound'), undefined)

  const month = percent => state(bars([...flat(100).map((_, i) => 100 + i), ...line(20, 201, 0), 201 * (1 + percent / 100)]), 'uptrend')
  assert.equal(month(5.1), 'confirmed')
  assert.equal(month(4.5), 'approach')
  assert.equal(month(3), undefined)
})

test('box: the judged bar is not part of its own range, and a breakout is held then lost', () => {
  const box = flat(30)
  const breakout = last => state(bars(last), 'breakout')
  assert.equal(breakout([...box, 102]), 'confirmed')
  assert.equal(breakout([...box, 100]), 'approach')
  assert.equal(breakout([...box, 97]), undefined)
  // A huge high on the judged bar itself must not move its own reference line.
  assert.equal(state(bars([...box, 102], i => i === 30 ? { high: 500 } : {}), 'breakout'), 'confirmed')
  const held = bars([...box, 103, 102.5, 102])
  assert.equal(state(held, 'breakout'), 'held')
  assert.equal(hit(held, 'breakout').first, day(30))
  assert.equal(hit(held, 'breakout').age, 0)
  const lost = bars([...box, 103, 102.5, 99])
  assert.equal(state(lost, 'breakout'), 'exited')
  assert.equal(hit(lost, 'breakout').age, 1)

  assert.equal(state(bars([...box, 98]), 'breakdown'), 'confirmed')
  assert.equal(state(bars([...box, 101]), 'breakdown'), 'approach')
  assert.equal(state(bars([...box, 105]), 'breakdown'), undefined)
  assert.equal(state(bars([...box, 97, 97.5]), 'breakdown'), 'held')
})

test('box: Bollinger squeeze and fresh upper-band break', () => {
  const calming = [...Array.from({ length: 40 }, (_, i) => 100 + (i % 2 ? 8 : -8)), ...Array.from({ length: 20 }, (_, i) => 100 + (i % 2 ? 0.2 : -0.2))]
  assert.ok(['confirmed', 'held'].includes(state(bars(calming), 'squeeze')))
  assert.equal(state(bars([...calming].reverse()), 'squeeze'), undefined)
  const quiet = Array.from({ length: 40 }, (_, i) => 100 + (i % 2 ? 1 : -1))
  assert.equal(state(bars([...quiet, 108]), 'upper-break'), 'confirmed')
  assert.equal(state(bars(quiet.slice(0, 39)), 'upper-break'), undefined)
})

test('reversal: five falls then a rise, near the low, and RSI leaving oversold', () => {
  const base = flat(70)
  assert.equal(state(bars([...base, 99, 98, 97, 96, 95, 96]), 'fall-rebound'), 'confirmed')
  assert.equal(state(bars([...base, 100, 98, 97, 96, 95, 96]), 'fall-rebound'), undefined)
  assert.equal(state(bars([...base, 99, 98, 97, 96, 95, 94]), 'fall-rebound'), undefined)

  // The 20-bar low is 100: 102 is 2% above it and up on the day, 104 is too far.
  assert.equal(state(bars([...base, 100, 102]), 'low-rebound'), 'confirmed')
  assert.equal(state(bars([...base, 101, 102]), 'low-rebound'), 'held')
  assert.equal(state(bars([...base, 104]), 'low-rebound'), undefined)
  assert.equal(state(bars([...base, 100, 102, 104]), 'low-rebound'), 'exited')
  assert.equal(state(bars([...base, 99]), 'low-rebound'), undefined)

  const drop = line(80, 300, -2)
  assert.equal(state(bars(drop), 'rsi-recovery'), 'approach')
  assert.equal(state(bars([...drop, drop.at(-1) + 40]), 'rsi-recovery'), 'confirmed')
  assert.equal(state(bars(line(80, 100, 2)), 'rsi-recovery'), undefined)
})

test('turnover: the average excludes the judged day, with estimates labelled', () => {
  const series = (ratio, close) => bars([...flat(30), close], i => ({ turnover: i === 30 ? ratio * 1000 : 1000 }))
  assert.equal(hit(series(2, 103), 'surge').v.ratio, 2)
  assert.equal(state(series(2, 103), 'surge'), 'confirmed')
  assert.equal(state(series(1.7, 103), 'surge'), 'approach')
  assert.equal(state(series(1.5, 101), 'volume-up'), 'confirmed')
  assert.equal(state(series(1.49, 101), 'volume-up'), undefined)
  assert.equal(state(series(1.6, 99), 'volume-up'), undefined)
  assert.equal(state(series(1.5, 101.4), 'sideways-volume'), 'confirmed')
  assert.equal(state(series(1.5, 98), 'sideways-volume'), undefined)
  assert.equal(hit(series(2, 103), 'surge').v.estimated, undefined)
  // Without reported turnover for the whole window, both sides of the ratio use close × volume.
  const estimated = hit(bars([...flat(30), 101], i => ({ volume: i === 30 ? 3000 : 1000, ...(i === 30 && { turnover: 1 }) })), 'surge')
  assert.equal(estimated.v.estimated, true)
  assert.equal(estimated.v.ratio, 3.03)
  // A surge one session ago is still listed, with its age and that day's own figures.
  const earlier = bars([...flat(30), 101, 101], i => ({ turnover: i === 30 ? 3000 : 1000 }))
  assert.equal(hit(earlier, 'surge').age, 1)
  assert.equal(hit(earlier, 'surge').v.ratio, 3)
})

test('relative strength compares the same sessions and is undetermined without the index', () => {
  const series = change => bars([...flat(30), 100 + change])
  const index = new Map(series(0).map(bar => [bar.date, 1000]))
  assert.ok(['confirmed', 'held'].includes(state(series(3.1), 'strong-vs-index', { index })))
  assert.equal(state(series(2.5), 'strong-vs-index', { index }), 'approach')
  assert.equal(state(series(1), 'strong-vs-index', { index }), undefined)
  assert.equal(state(series(-3.1), 'weak-vs-index', { index }), 'confirmed')
  assert.ok(evaluate(series(5)).undetermined.includes('strong-vs-index'))
  const gap = new Map([...index].filter(([date]) => date !== day(10)))
  assert.ok(evaluate(series(5), { index: gap }).undetermined.includes('strong-vs-index'))
})

test('investor flow: same day joint buying and unbroken streaks only', () => {
  const series = bars(flat(10))
  const flows = rows => new Map(rows.map(([i, foreign, institution]) => [day(i), { foreign, institution }]))
  assert.equal(state(series, 'flow-joint', { flows: flows([[9, 5, 3]]) }), 'confirmed')
  assert.equal(state(series, 'flow-joint', { flows: flows([[9, 5, -3]]) }), undefined)
  const three = hit(series, 'flow-streak', { flows: flows([[7, 1, -1], [8, 1, 1], [9, 1, 1]]) })
  assert.deepEqual([three.v.foreignDays, three.v.institutionDays], [3, 2])
  // Day 8 is missing: the run restarts there instead of being assumed.
  assert.equal(state(series, 'flow-streak', { flows: flows([[7, 1, 1], [9, 1, 1]]) }), undefined)
  assert.ok(evaluate(series).undetermined.includes('flow-streak'))
})

test('short history is undetermined, not negative', () => {
  const { hits, undetermined } = evaluate(bars(flat(15)))
  assert.deepEqual(hits, [])
  for (const id of ['pullback', 'uptrend', 'breakout', 'rsi-recovery', 'surge']) assert.ok(undetermined.includes(id), id)
})

test('views: one row per symbol and signal, watchlist rows, and the owner-only KOSPI comparison', () => {
  const series = bars([...flat(30), 108], i => ({ turnover: i === 30 ? 5000 : 1000 }))
  const index = new Map(series.map(bar => [bar.date, 1000]))
  const hits = screenSymbol({ m: 'KR', x: 'KOSPI', s: '005930', n: '삼성전자' }, series, { index })
  const snapshot = { computedAt: 'now', computeMs: 1, markets: { KR: { status: 'available', index: 'KOSPI' } }, hits }
  const owner = overviewView(snapshot, { owner: true, watch: ['KR:005930'] })
  const member = overviewView(snapshot, { watch: ['KR:005930'] })
  assert.equal(owner.counts['strong-vs-index'].KR.confirmed, 1)
  assert.equal(member.counts['strong-vs-index'].KR.confirmed, 0)
  assert.equal(member.markets.KR.index, null)
  assert.equal(snapshot.markets.KR.index, 'KOSPI')
  assert.ok(!member.watch.some(row => row.sig === 'strong-vs-index'))
  assert.equal(member.summary.KR.symbols, 1)
  assert.equal(member.watch[0].all.length, member.summary.KR.hits)
  assert.equal(listView(snapshot, { signal: 'surge' }).items.length, 1)
  assert.equal(listView(snapshot, { signal: 'strong-vs-index' }).items.length, 0)
})

test('the up, down and watch groups cover exactly the stocks with a signal, and counts match the rows', () => {
  const row = (m, s, sig, st) => ({ m, x: m, s, n: s, sig, st, first: 'd', last: 'd', age: 0, v: {}, money: 1 })
  const hits = [row('KR', '000001', 'uptrend', 'confirmed'), row('KR', '000001', 'breakdown', 'confirmed'), row('KR', '000002', 'pullback', 'approach'),
    row('KR', '000003', 'uptrend', 'exited'), row('US', 'AAA', 'squeeze', 'held'), row('US', 'AAA', 'surge', 'approach')]
  const view = overviewView({ computedAt: 'now', computeMs: 1, markets: {}, hits }, { owner: true })
  for (const market of ['KR', 'US']) {
    const own = hits.filter(hit => hit.m === market)
    const { symbols, unique } = view.summary[market]
    assert.equal(symbols, new Set(own.map(hit => hit.s)).size)
    // One stock can be in two groups, never in none.
    assert.ok(Math.max(unique.up, unique.down, unique.watch) <= symbols && unique.up + unique.down + unique.watch >= symbols)
    assert.equal(signals.reduce((sum, signal) => sum + Object.values(view.counts[signal.id][market]).reduce((a, b) => a + b, 0), 0), own.length)
  }
  const { up, down, watch } = view.summary.KR.unique
  assert.deepEqual({ up, down, watch }, { up: 1, down: 2, watch: 1 })
})

test('a day figure is dated: the confirmation day for events, otherwise the latest bar', () => {
  assert.equal(dayFigureDate({ sig: 'fall-rebound', st: 'confirmed', last: '2026-12-11' }), '12-11')
  assert.equal(dayFigureDate({ sig: 'weak-vs-index', st: 'held', last: '2026-12-14' }), '12-14')
  assert.equal(dayFigureDate({ sig: 'weak-vs-index', st: 'exited', last: '2026-12-11' }), '최근 거래일')
})

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'screener-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const krx = join(root, 'krx'), us = join(root, 'us')
  await Promise.all([krx, join(us, 'stocks'), join(us, 'indices')].map(path => mkdir(path, { recursive: true })))
  // 30 weekdays ending 2026-11-20. 000001 is steady, 000002 splits 5:1 ten sessions ago, 000003 misses a day.
  const dates = []
  for (let time = Date.parse('2026-11-20'); dates.length < 30; time -= 86_400_000) {
    if (![0, 6].includes(new Date(time).getUTCDay())) dates.unshift(new Date(time).toISOString().slice(0, 10))
  }
  const price = (symbol, i) => symbol === '000002' && i < 20 ? 500 : 100
  const symbols = ['000001', '000002', '000003']
  for (const market of ['KOSPI', 'KOSDAQ']) {
    for (const [i, date] of dates.slice(0, -1).entries()) {
      const rows = symbols.filter(symbol => !(symbol === '000003' && i === 25))
        .map(symbol => [symbol, price(symbol, i), price(symbol, i), price(symbol, i), price(symbol, i), 1000])
      await writeFile(join(krx, `ohlcv-${market}-${date}.json`), JSON.stringify({ date, rows: market === 'KOSPI' ? rows : [], noTrades: market === 'KOSPI' ? [] : ['999999'] }))
    }
  }
  const latest = dates.at(-1)
  const snapshot = rows => JSON.stringify({ version: 1, history: [], data: { date: latest, collectedAt: latest + 'T10:00:00.000Z', rows } })
  const trade = symbol => ({ symbol, name: '종목' + symbol, open: 100, high: 100, low: 100, price: 100, volume: 1000, tradingDate: latest })
  await writeFile(join(krx, 'sto-stk_bydd_trd.json'), snapshot(symbols.map(trade)))
  await writeFile(join(krx, 'sto-ksq_bydd_trd.json'), snapshot([]))
  return { root, krx, us, dates, latest }
}

test('KRX series come from saved files and stop at gaps and price-basis breaks', async t => {
  const { krx, latest } = await fixture(t)
  const provider = createKrxProvider({ scheduledOnly: true, root: krx, key: 'fixture', clock: () => Date.parse('2026-11-21T03:00:00Z'),
    fetchImpl() { throw new Error('the screener must not call KRX') } })
  const series = await provider.screenerSeries('KOSPI')
  assert.equal(series.date, latest)
  const length = Object.fromEntries(series.stocks.map(stock => [stock.symbol, stock.bars.length]))
  assert.deepEqual(length, { '000001': 30, '000002': 10, '000003': 4 })
  assert.equal(series.basisBreak, 1)
  assert.equal(await provider.screenerStale(), false)
  const behind = createKrxProvider({ scheduledOnly: true, root: krx, key: 'fixture', clock: () => Date.parse('2026-12-14T03:00:00Z') })
  assert.equal(await behind.screenerStale(), true)
  assert.equal(series.stocks[0].bars.at(-1).date, latest)
})

test('the long read keeps older days as closes, under the same gap and price-basis rules', async t => {
  const { krx } = await fixture(t)
  const provider = createKrxProvider({ scheduledOnly: true, root: krx, key: 'fixture', clock: () => Date.parse('2026-11-21T03:00:00Z') })
  const series = await provider.screenerSeries('KOSPI', 5, 30)
  const shape = Object.fromEntries(series.stocks.map(stock => [stock.symbol, [stock.bars.length, stock.older.length]]))
  assert.deepEqual(shape, { '000001': [5, 25], '000002': [5, 5], '000003': [4, 0] })
  assert.equal(series.basisBreak, 0)
  assert.equal((await provider.screenerSeries('KOSPI')).stocks[0].older, undefined)
  // The count describes the bars the other signals read: a break only in the far part is not added to it.
  assert.equal((await provider.screenerSeries('KOSPI', 5)).basisBreak, 0)
})

test('snapshot is calculated once per data version and keeps a failed market out of the fresh results', async () => {
  let builds = 0, version = 'a', broken = false, now = 0
  const series = bars([...flat(30), 108], i => ({ turnover: i === 30 ? 5000 : 1000 }))
  const krx = { screenerVersion: async () => version, async screenerSeries() {
    builds++
    if (broken) throw new Error('read failed')
    return { date: day(30), suspended: 0, basisBreak: 0, stocks: [{ symbol: '000001', name: 'A', bars: series }] }
  } }
  const current = createScreener({ krx, clock: () => now })
  const first = await current()
  assert.equal(first.markets.KR.status, 'available')
  assert.equal(first.markets.US.status, 'unsupported')
  assert.equal(first.markets.KR.index, null)
  assert.equal(builds, 2)
  now = 3_600_000
  const settle = () => new Promise(resolve => setTimeout(resolve, 30))
  await current()
  await settle()
  assert.equal(builds, 2)
  version = 'b'; broken = true; now = 7_200_000
  await current()
  await settle()
  now = 7_200_001
  const stale = await current()
  assert.equal(stale.markets.KR.status, 'stale')
  assert.equal(stale.markets.KR.tradingDate, day(30))
  assert.ok(stale.hits.length > 0)
})

test('screener routes are for approved members only and collect nothing', async t => {
  const { us } = await fixture(t)
  const raw = bars(line(200, 100, 1)).map(({ date, ...bar }) => ({ tradingDate: date, ...bar }))
  const record = symbol => JSON.stringify({ version: 1, symbol, snapshot: { raw, adjusted: raw, tradingDate: raw.at(-1).tradingDate,
    observedAt: '2026-11-21T00:00:00Z', collectedAt: '2026-11-21T00:00:00Z', nextSessionClose: '2026-11-23T21:00:00Z' } })
  await writeFile(join(us, 'stocks', 'AAPL.json'), record('AAPL'))
  await writeFile(join(us, 'indices', '^GSPC.json'), record('^GSPC'))
  const memberUs = createUsMarketProvider({ root: us, clock: () => Date.parse('2026-11-22T12:00:00Z') })
  let status = 'pending'
  const app = await buildApp({ logger: false, memberUs,
    membership: { verify: token => token === 'test.ok.token' ? { id: 'member' } : null, read: () => ({ status }), isAdmin: () => false } })
  t.after(() => app.close())
  const headers = { authorization: 'Bearer test.ok.token' }
  assert.equal((await app.inject('/api/v1/screener')).statusCode, 401)
  assert.equal((await app.inject({ url: '/api/v1/screener', headers })).statusCode, 403)
  assert.equal((await app.inject('/api/v1/discovery')).statusCode, 401)
  assert.equal((await app.inject({ url: '/api/v1/discovery', headers })).statusCode, 403)
  status = 'approved'
  const response = await app.inject({ url: '/api/v1/screener?watch=US:AAPL', headers })
  assert.equal(response.statusCode, 200, response.body)
  const body = response.json()
  assert.equal(body.markets.US.analyzed, 1)
  assert.equal(body.markets.US.tradingDate, raw.at(-1).tradingDate)
  assert.equal(body.markets.KR.status, 'unsupported')
  assert.ok(body.watch.some(row => row.sig === 'uptrend'))
  assert.equal((await app.inject({ url: '/api/v1/screener/signals/uptrend', headers })).json().total.US, 1)
  assert.equal((await app.inject({ url: '/api/v1/screener/signals/nope', headers })).statusCode, 400)
  assert.equal((await app.inject({ url: '/api/v1/screener/states/held', headers })).statusCode, 200)
  assert.equal((await app.inject({ url: '/api/v1/screener?watch=../x', headers })).statusCode, 400)
  // Auto-discovery sits behind the same approval gate and serves the stored result only.
  assert.equal((await app.inject({ url: '/api/v1/discovery', headers })).json().markets.KR.status, 'unsupported')
})

test('a later bar without turnover does not change an earlier judgment, and a held break keeps its line', () => {
  const surged = bars([...flat(30), 101], i => ({ turnover: i === 30 ? 3000 : 1000 }))
  const later = bars([...flat(30), 101, 101], i => ({ ...(i < 31 && { turnover: i === 30 ? 3000 : 1000 }) }))
  assert.equal(hit(surged, 'surge').v.ratio, 3)
  assert.deepEqual([hit(later, 'surge').v.ratio, hit(later, 'surge').age], [3, 1])
  assert.equal(hit(bars([...flat(30), 103, 102]), 'breakout').v.distance, 2)
})

test('undetermined stocks are counted, both boards share one day, and stale data reports no new signal', async () => {
  const series = length => bars(flat(length))
  const krx = { screenerVersion: async () => 'a', async screenerSeries(market) {
    const length = market === 'KOSPI' ? 31 : 30
    return { date: day(length - 1), suspended: 0, basisBreak: 0, stocks: [{ symbol: market === 'KOSPI' ? '000001' : '000002', name: 'A', bars: series(length) }] }
  } }
  const memberUs = { screenerVersion: async () => 'a', async screenerSeries() {
    return { failed: 0, index: [], stocks: [{ symbol: 'AAPL', name: 'AAPL', staleAt: 0, bars: bars([...flat(30), 108]) }] }
  } }
  const snapshot = await createScreener({ krx, memberUs })()
  assert.deepEqual([snapshot.markets.KR.tradingDate, snapshot.markets.KR.analyzed, snapshot.markets.KR.delayed], [day(30), 1, 1])
  assert.equal(snapshot.markets.KR.undetermined.pullback, 1)
  assert.equal(snapshot.markets.US.status, 'stale')
  const view = overviewView(snapshot)
  assert.equal(view.summary.US.fresh, 0)
  assert.equal(view.markets.KR.undetermined['strong-vs-index'], 1)
})

test('each market is recalculated only for its own new data, and turns stale without recalculation', async () => {
  const reads = { KR: 0, US: 0 }
  let krVersion = 'a', now = 1_000, behind = false
  const series = bars([...flat(30), 108])
  const krx = { screenerVersion: async () => krVersion, screenerStale: async () => behind,
    async screenerSeries() { reads.KR++; return { date: day(30), suspended: 0, basisBreak: 0, stocks: [{ symbol: '000001', name: 'A', bars: series }] } } }
  const memberUs = { screenerVersion: async () => 'u', async screenerSeries() {
    reads.US++
    return { failed: 0, index: [], stocks: [{ symbol: 'AAPL', name: 'AAPL', staleAt: 10_000_000, bars: series }] }
  } }
  const current = createScreener({ krx, memberUs, clock: () => now })
  const settle = async () => { await current(); await new Promise(resolve => setTimeout(resolve, 30)); return current() }
  const first = await current()
  assert.deepEqual(reads, { KR: 2, US: 1 })
  now = 20_000_000; behind = true
  const aged = await settle()
  assert.deepEqual(reads, { KR: 2, US: 1 })
  assert.deepEqual([aged.markets.KR.status, aged.markets.US.status, aged.computedAt], ['stale', 'stale', first.computedAt])
  assert.deepEqual([first.markets.US.outdated, aged.markets.US.outdated, aged.markets.KR.outdated], [0, 1, 0])
  now = 30_000_000; behind = false; krVersion = 'b'
  const next = await settle()
  assert.deepEqual(reads, { KR: 4, US: 1 })
  assert.equal(next.markets.KR.status, 'available')
})

test('a calculation with a gap the data version cannot show is repeated later', async () => {
  let reads = 0, now = 1_000, failed = 1
  const series = bars([...flat(30), 108])
  const memberUs = { screenerVersion: async () => 'u', async screenerSeries() {
    reads++
    return { failed, index: [], stocks: [{ symbol: 'AAPL', name: 'AAPL', bars: series }] }
  } }
  const current = createScreener({ memberUs, clock: () => now })
  const settle = async () => { await current(); await new Promise(resolve => setTimeout(resolve, 30)); return current() }
  assert.equal((await current()).markets.US.failed, 1)
  now += 4_000_000; failed = 0
  assert.equal((await settle()).markets.US.failed, 0)
  now += 4_000_000
  await settle()
  assert.equal(reads, 2)
})

test('a KOSPI series short of the judged day is asked for again', async () => {
  let reads = 0, now = 1_000, last = day(29)
  const series = bars([...flat(30), 108])
  const krx = { screenerVersion: async () => 'a', screenerStale: async () => false,
    async screenerSeries() { return { date: day(30), suspended: 0, basisBreak: 0, stocks: [{ symbol: '000001', name: 'A', bars: series }] } } }
  const toss = { enabled: true, configured: true, async indicatorCandles() { reads++; return { bars: [{ tradingDate: last, close: 1 }] } } }
  const current = createScreener({ krx, toss, clock: () => now })
  const settle = async () => { await current(); await new Promise(resolve => setTimeout(resolve, 30)); return current() }
  await current()
  now += 4_000_000; last = day(30)
  await settle()
  now += 4_000_000
  await settle()
  assert.equal(reads, 2)
})

test('a confirmation from an earlier bar is past, not one of today\'s new signals', async () => {
  const { overviewView, signalAge } = await import('./signals-provider.mjs')
  const hit = (s, id, state, first, last, age) => ({ m: 'KR', s, n: s, id, sig: id, st: state, state, first, last, age, v: {}, money: 1 })
  const hits = [hit('000001', 'volume-up', 'confirmed', '2026-12-15', '2026-12-15', 0), hit('000002', 'volume-up', 'confirmed', '2026-12-11', '2026-12-11', 2),
    hit('000003', 'uptrend', 'held', '2026-12-11', '2026-12-15', 0), hit('000004', 'uptrend', 'exited', '2026-12-10', '2026-12-14', 1)]
  assert.deepEqual(hits.map(signalAge), ['fresh', 'past', 'held', 'past'])
  const view = overviewView({ computedAt: 'now', markets: { KR: { status: 'available' }, US: { status: 'available' } }, hits }, { owner: true })
  const { fresh, held, risk } = view.summary.KR.unique
  assert.deepEqual({ fresh, held, risk }, { fresh: 1, held: 1, risk: 0 })
  const stale = overviewView({ computedAt: 'now', markets: { KR: { status: 'stale' }, US: { status: 'available' } }, hits }, { owner: true })
  assert.equal(stale.summary.KR.unique.fresh, 0)
})
