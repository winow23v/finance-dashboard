import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { deflateRawSync } from 'node:zlib'
import { parseSegments, readZipEntries, segmentsFromXbrlZip } from './dart-segments-provider.mjs'

// Fixture: real facts trimmed from OPEN DART fnlttXbrl.xml for 005930 사업보고서 2024.12 (rcept_no 20250311001085).
const fixture = name => readFileSync(new URL('./test-fixtures/' + name, import.meta.url), 'utf8')
const instance = fixture('dart-segments-005930-2024.xbrl')
const labels = fixture('dart-segments-005930-2024_lab-ko.xml')

function zip(files) {
  const locals = [], central = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text), packed = deflateRawSync(body), nameBytes = Buffer.from(name)
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8)
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(nameBytes.length, 26)
    const dir = Buffer.alloc(46); dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10)
    dir.writeUInt32LE(packed.length, 20); dir.writeUInt32LE(body.length, 24); dir.writeUInt16LE(nameBytes.length, 28); dir.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, packed); central.push(dir, nameBytes)
    offset += 30 + nameBytes.length + packed.length
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

test('consolidated segment revenue and operating income are read exactly as filed, newest period first', () => {
  const periods = parseSegments(instance, labels)
  assert.deepEqual(periods.map(period => [period.start, period.end, period.scope]), [['2024-01-01', '2024-12-31', 'consolidated'], ['2023-01-01', '2023-12-31', 'consolidated']])
  const [latest] = periods
  assert.deepEqual(latest.segments.map(row => row.name), ['DX 부문', 'DS 부문', 'SDC', 'Harman'])
  const ds = latest.segments.find(row => row.name === 'DS 부문')
  assert.equal(typeof ds.revenue, 'number'); assert.equal(ds.decimals, '-6')
  assert.ok(latest.segments.every(row => Number.isInteger(row.revenue)))
  // Reconciling items stay separate from operating segments.
  assert.ok(latest.reconciling.every(row => !/OperatingSegments/.test(row.member)))
  assert.ok(!latest.segments.some(row => /Reconciling/.test(row.member)))
})

test('separate-statement facts are used only when there are no consolidated segment facts', () => {
  const separateOnly = instance.replace(/<xbrli:context id="[^"]+">(?:(?!<\/xbrli:context>)[\s\S])*?ifrs-full:ConsolidatedMember[\s\S]*?<\/xbrli:context>/g, '')
  assert.ok(!separateOnly.includes('ifrs-full:ConsolidatedMember'))
  const periods = parseSegments(separateOnly, labels)
  assert.ok(periods.length > 0 && periods.every(period => period.scope === 'separate'))
})

test('the XBRL ZIP is read without extra dependencies and malformed archives are rejected', () => {
  const periods = segmentsFromXbrlZip(zip({ 'entity00126380_2024-12-31.xbrl': instance, 'entity00126380_2024-12-31_lab-ko.xml': labels, 'other.xsd': '<x/>' }))
  assert.equal(periods[0].segments[0].name, 'DX 부문')
  assert.equal(readZipEntries(zip({ 'a.txt': 'hello' })).get('a.txt'), 'hello')
  assert.throws(() => readZipEntries(Buffer.from('not a zip')), /ZIP_END_NOT_FOUND/)
  assert.throws(() => segmentsFromXbrlZip(zip({ 'a.txt': 'x' })), /XBRL_INSTANCE_MISSING/)
})
