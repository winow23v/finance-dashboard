import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { noSelection, pruneSelection, shownMarks, togglePin, zoneKey, zoneMarks, minuteBasisMatches } from './levels.ts'

const support = { low: 90, high: 92 }, resistance = { low: 110, high: 110 }, second = { low: 80, high: 81 }
const groups = [
  { group: 'support', label: '지지', zones: [support, second] },
  { group: 'resistance', label: '저항', zones: [resistance] },
  { group: 'testing', label: '종가 위치', zones: [support] },
]
const marks = zoneMarks(groups)
const supportKey = zoneKey('support', support), resistanceKey = zoneKey('resistance', resistance)
const hover = (selection, preview) => ({ ...selection, preview })

test('a mouse preview covers the pinned level and leaving it brings the pin back', () => {
  for (const [pinned, other] of [[supportKey, resistanceKey], [resistanceKey, supportKey]]) {
    const held = togglePin(noSelection, pinned)
    assert.equal(shownMarks(marks, hover(held, other)), marks.get(other))
    assert.equal(shownMarks(marks, hover(held, null)), marks.get(pinned))
  }
  assert.equal(shownMarks(marks, hover(noSelection, supportKey)), marks.get(supportKey))
  assert.equal(shownMarks(marks, noSelection), undefined)
})

test('one level is pinned at a time and pressing it again releases it, even under the pointer', () => {
  const next = togglePin(togglePin(noSelection, supportKey), resistanceKey)
  assert.equal(next.pinned, resistanceKey)
  assert.equal(shownMarks(marks, next), marks.get(resistanceKey))
  assert.deepEqual(togglePin(hover(next, resistanceKey), resistanceKey), noSelection)
})

test('equal prices in different lists have different identities', () => {
  const testing = zoneKey('testing', support)
  assert.notEqual(testing, supportKey)
  assert.deepEqual(marks.get(testing).map(mark => mark.label), ['종가 위치 하단', '종가 위치 상단'])
  assert.deepEqual(marks.get(supportKey).map(mark => mark.label), ['지지 하단', '지지 상단'])
})

test('a refresh keeps a level that still exists and forgets one that changed or went away', () => {
  const held = togglePin(noSelection, supportKey)
  assert.equal(pruneSelection(zoneMarks(structuredClone(groups)), held), held)
  const moved = zoneMarks([{ group: 'support', label: '지지', zones: [{ low: 90, high: 93 }] }])
  assert.deepEqual(pruneSelection(moved, hover(held, resistanceKey)), noSelection)
  assert.deepEqual(pruneSelection(zoneMarks([]), held), noSelection)
})

// Source checks, since these tests run without a DOM.
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')

test('the zone lists share the selection instead of holding their own', () => {
  const list = read('../TechnicalSummary.tsx').match(/function ZoneList\([\s\S]*?\nfunction /)?.[0]
  assert.ok(list)
  assert.doesNotMatch(list, /useState/)
})

test('marking a level redraws price lines only, never the chart', () => {
  const dependencies = [...read('../charts/PriceChart.tsx').matchAll(/\}, \[([^\]]*)\]\)/g)].map(match => match[1])
  assert.ok(dependencies.includes('marks, built'))
  const rebuild = dependencies.find(list => list.startsWith('bars, lines'))
  assert.ok(rebuild)
  assert.doesNotMatch(rebuild, /\bmarks\b/)
})

test('minute bars draw a level only after the price basis was checked', () => {
  const panel = read('../StockHistoryChart.tsx').match(/function MinuteChartPanel[\s\S]*$/)?.[0]
  assert.ok(panel)
  assert.match(panel, /return minuteBasisMatches\(adjustment, daily,/)
  assert.match(panel, /marks=\{sameBasis \? levels\?\.marks : undefined\}/)
  assert.match(panel, /setRange\?\.\(sameBasis && bars\.length/)
})

test('minute bars take adjusted levels only when every session shows the same price basis', () => {
  const daily = [{ tradingDate: '2026-12-10', low: 95, high: 105 }, { tradingDate: '2026-12-11', low: 98, high: 108 }]
  const same = [{ date: '2026-12-10', close: 101 }, { date: '2026-12-11', close: 103 }]
  assert.equal(minuteBasisMatches('unadjusted', [], []), true)
  assert.equal(minuteBasisMatches('split-adjusted', daily, same), true)
  // A split between the two series: the shared day is out of range.
  assert.equal(minuteBasisMatches('split-adjusted', daily, [{ date: '2026-12-11', close: 208 }]), false)
  // One verified session does not vouch for another: an older one off basis, or a newer one without a daily bar.
  assert.equal(minuteBasisMatches('split-adjusted', daily, [{ date: '2026-12-10', close: 150 }, ...Array(20).fill(same[1])]), false)
  assert.equal(minuteBasisMatches('split-adjusted', daily, [...same, { date: '2026-12-14', close: 69 }]), false)
  assert.equal(minuteBasisMatches('split-adjusted', daily, []), false)
  assert.equal(minuteBasisMatches('total-return-adjusted', daily, same), false)
  assert.equal(minuteBasisMatches('unknown', daily, same), false)
})
