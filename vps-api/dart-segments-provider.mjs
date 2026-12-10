import { inflateRawSync } from 'node:zlib'

// Operating-segment revenue from the OPEN DART "재무제표 원본파일(XBRL)" (fnlttXbrl.xml, a ZIP of the filed XBRL).
// Pure parsing only: no network here. Facts are read exactly as filed; nothing is summed, scaled or estimated.
// Verified against 005930's 2024 사업보고서 (rcept_no 20250311001085): segment members sit on
// ifrs-full:SegmentConsolidationItemsAxis with Revenue / dart:OperatingIncomeLoss facts per segment.

// The API host has 1 GB of memory: an entry larger than this is refused before it is inflated.
const MAX_ENTRY_BYTES = 32 * 1024 * 1024

// Minimal ZIP reader (central directory; stored and deflate entries). Throws on anything unexpected.
export function readZipEntries(buffer, wanted = () => true) {
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  let end = -1
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65_557); i--) {
    if (data.readUInt32LE(i) === 0x06054b50) { end = i; break }
  }
  if (end < 0) throw new Error('ZIP_END_NOT_FOUND')
  const count = data.readUInt16LE(end + 10)
  let offset = data.readUInt32LE(end + 16)
  const entries = new Map()
  for (let n = 0; n < count; n++) {
    if (data.readUInt32LE(offset) !== 0x02014b50) throw new Error('ZIP_DIRECTORY_INVALID')
    const method = data.readUInt16LE(offset + 10)
    const compressed = data.readUInt32LE(offset + 20)
    const size = data.readUInt32LE(offset + 24)
    const nameLength = data.readUInt16LE(offset + 28)
    const extraLength = data.readUInt16LE(offset + 30)
    const commentLength = data.readUInt16LE(offset + 32)
    const local = data.readUInt32LE(offset + 42)
    const name = data.subarray(offset + 46, offset + 46 + nameLength).toString('utf8')
    offset += 46 + nameLength + extraLength + commentLength
    if (!wanted(name)) continue
    if (size > MAX_ENTRY_BYTES) throw new Error('ZIP_ENTRY_TOO_LARGE')
    if (data.readUInt32LE(local) !== 0x04034b50) throw new Error('ZIP_LOCAL_INVALID')
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28)
    const raw = data.subarray(start, start + compressed)
    const content = method === 0 ? raw : method === 8 ? inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES }) : null
    if (!content || content.length !== size) throw new Error('ZIP_ENTRY_UNSUPPORTED')
    entries.set(name, content.toString('utf8'))
  }
  return entries
}

const decode = text => text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim()
// Filers tag segments on either axis (005930 uses SegmentConsolidationItemsAxis; SegmentsAxis is the IFRS standard one).
const SEGMENT_AXES = ['ifrs-full:SegmentConsolidationItemsAxis', 'ifrs-full:SegmentsAxis']
const SCOPE_AXIS = 'ifrs-full:ConsolidatedAndSeparateFinancialStatementsAxis'
const GROUP_MEMBERS = /^ifrs-full:(?:OperatingSegmentsMember|ReportableSegmentsMember|SegmentsMember)$/
const concepts = { 'ifrs-full:Revenue': 'revenue', 'dart:OperatingIncomeLoss': 'operatingIncome' }

function labelsFrom(labelXml = '') {
  const labels = new Map()
  for (const match of labelXml.matchAll(/xlink:label="Label_label_([A-Za-z0-9-]+)_([A-Za-z0-9_-]+?)_ko"[^>]*>([^<]+)</g)) {
    labels.set(match[1] + ':' + match[2], decode(match[3]).replace(/\s*\[구성요소\]$/, ''))
  }
  return labels
}

/**
 * Returns segment rows per reporting period for the consolidated statements (separate statements only when the filing
 * has no consolidated segment facts). Each value is the filed integer in KRW; `decimals` is kept as filed.
 * Reconciling / elimination members are returned apart from operating segments and never summed into them.
 */
export function parseSegments(instanceXml, labelXml) {
  const labels = labelsFrom(labelXml)
  const contexts = new Map()
  for (const match of instanceXml.matchAll(/<xbrli:context id="([^"]+)">([\s\S]*?)<\/xbrli:context>/g)) {
    const [, id, body] = match
    const members = Object.fromEntries([...body.matchAll(/<xbrldi:explicitMember dimension="([^"]+)">([^<]+)<\/xbrldi:explicitMember>/g)].map(m => [m[1], m[2].trim()]))
    // Two tagging styles are seen: 2024 filings put each segment on SegmentConsolidationItemsAxis; 2025 filings (005930)
    // put it on SegmentsAxis and add SegmentConsolidationItemsAxis = OperatingSegmentsMember as a qualifier.
    const [itemsAxis, segmentsAxis] = SEGMENT_AXES
    const qualifier = members[itemsAxis]
    const qualified = members[segmentsAxis] && (!qualifier || GROUP_MEMBERS.test(qualifier))
    const member = qualified ? members[segmentsAxis] : members[itemsAxis] ?? members[segmentsAxis]
    if (!member) continue
    const used = qualified ? [segmentsAxis, ...(qualifier ? [itemsAxis] : [])] : [members[itemsAxis] ? itemsAxis : segmentsAxis]
    const start = body.match(/<xbrli:startDate>([^<]+)</)?.[1], end = body.match(/<xbrli:endDate>([^<]+)</)?.[1]
    // Only plain segment × scope contexts: extra dimensions (products, regions) are a different breakdown.
    if (!start || !end || Object.keys(members).some(name => !used.includes(name) && name !== SCOPE_AXIS)) continue
    // The all-segments total (e.g. 영업부문 = OperatingSegmentsMember) is not a segment of its own.
    if (GROUP_MEMBERS.test(member)) continue
    contexts.set(id, { member, scope: members[SCOPE_AXIS] === 'ifrs-full:SeparateMember' ? 'separate' : 'consolidated', start, end })
  }
  const rows = new Map()
  for (const match of instanceXml.matchAll(/<((?:ifrs-full|dart):[A-Za-z]+)\s([^>]*)>([^<]*)<\/\1>/g)) {
    const [, concept, attrs, raw] = match
    const field = concepts[concept]
    const context = contexts.get(attrs.match(/contextRef="([^"]+)"/)?.[1])
    if (!field || !context || !/unitRef="KRW"/.test(attrs) || !/^-?\d+$/.test(raw.trim())) continue
    const key = [context.scope, context.start, context.end, context.member].join('|')
    const row = rows.get(key) ?? { scope: context.scope, start: context.start, end: context.end, member: context.member,
      name: labels.get(context.member) ?? context.member.split(':')[1], reconciling: /Reconciling|Elimination|Unallocated|Adjustment|ConsolidationItems?Member$/i.test(context.member),
      // Operating segments (IFRS 8) and revenue disaggregation by product (IFRS 15, e.g. 000660 DRAM/NAND) are different
      // breakdowns; they are never mixed in one list.
      basis: /OperatingSegments/.test(context.member) ? 'operating-segments' : /RevenueFromContracts/.test(context.member) ? 'revenue-disaggregation' : 'other',
      revenue: null, operatingIncome: null, decimals: null }
    row[field] = Number(raw.trim())
    row.decimals ??= attrs.match(/decimals="([^"]+)"/)?.[1] ?? null
    rows.set(key, row)
  }
  const found = [...rows.values()]
  const basis = ['operating-segments', 'revenue-disaggregation', 'other'].find(name => found.some(row => !row.reconciling && row.basis === name))
  // Reconciling members carry no basis of their own; they belong to the operating-segment table when that is chosen.
  const all = found.filter(row => row.reconciling ? basis === 'operating-segments' : row.basis === basis)
  const scope = all.some(row => row.scope === 'consolidated' && !row.reconciling) ? 'consolidated' : 'separate'
  const periods = new Map()
  for (const row of all.filter(row => row.scope === scope)) {
    const key = row.start + '|' + row.end
    const period = periods.get(key) ?? { start: row.start, end: row.end, scope, basis, segments: [], reconciling: [] }
    const { member, name, revenue, operatingIncome, decimals } = row
    ;(row.reconciling ? period.reconciling : period.segments).push({ member, name, revenue, operatingIncome, decimals })
    periods.set(key, period)
  }
  return [...periods.values()].sort((a, b) => b.end.localeCompare(a.end))
    .map(period => ({ ...period, segments: period.segments.sort((a, b) => (b.revenue ?? -Infinity) - (a.revenue ?? -Infinity)) }))
}

export function segmentsFromXbrlZip(buffer) {
  const entries = readZipEntries(buffer, name => /\.xbrl$/.test(name) || /_lab-ko\.xml$/.test(name))
  const instance = [...entries].find(([name]) => name.endsWith('.xbrl'))?.[1]
  if (!instance) throw new Error('XBRL_INSTANCE_MISSING')
  const labels = [...entries].find(([name]) => name.endsWith('_lab-ko.xml'))?.[1] ?? ''
  return parseSegments(instance, labels)
}
