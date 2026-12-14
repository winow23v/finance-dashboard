#!/usr/bin/env node
// Read-only view of the persisted DART collection queue, request budget, filing check and saved financial snapshots.
// Makes no network call and writes nothing. Run on the API server, from a checkout, as the API service account:
//   sudo ops/api-account/run-as-api.sh --script ops/dart/queue-status.mjs /var/lib/finance-dart/financials [symbol ...]
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Same default as the API when DART_FINANCIAL_CACHE_DIR is unset or empty. Pass the deployed path when run from a checkout.
const root = process.argv[2] || fileURLToPath(new URL('../../vps-api/.dart-cache/', import.meta.url))
// 대원전선, 두산에너빌리티, 지니언스, 파수, 현대해상
const targets = process.argv.length > 3 ? process.argv.slice(3) : ['006340', '034020', '263860', '150900', '001450']
const files = await readdir(root)
const json = async name => { try { return JSON.parse(await readFile(join(root, name), 'utf8')) } catch (error) { return { error: error.code ?? 'UNREADABLE' } } }
const iso = value => Number.isFinite(value) ? new Date(value).toISOString() : null
const queue = await json('.queue-state.json'), budget = await json('.request-budget.json'), filings = await json('.filing-state.json')
const items = Object.entries(queue.items ?? {})
const count = (list, pick) => list.reduce((out, entry) => { const key = pick(entry); if (key) out[key] = (out[key] ?? 0) + 1; return out }, {})

const periods = { 11011: 'annual', 11013: 'q1', 11012: 'half', 11014: 'q3' }
const snapshots = await Promise.all(files.flatMap(name => {
  const match = /^([0-9A-Z]{6})-([0-2]|interim)\.json$/.exec(name)
  return match ? [json(name).then(saved => ({ symbol: match[1], interim: match[2] === 'interim', file: name, saved }))] : []
}))
const describe = ({ saved }) => ({
  year: saved.statement?.status === 'available' ? saved.year : null, period: periods[saved.statement?.reportCode] ?? null,
  status: saved.statement?.status ?? saved.error ?? 'invalid', reason: saved.statement?.reason ?? null, scope: saved.statement?.scope ?? null,
  receipt: saved.statement?.receipt?.id ?? null, fiscalEnd: saved.statement?.fiscalEnd ?? null, savedAt: iso(saved.savedAt),
})
// Evidence for annual period checks: which statement carries income, and which statements have a fiscal period.
const periodEvidence = ({ saved }) => ({
  incomeStatements: [...new Set((saved.statement?.accounts ?? []).filter(row => ['revenue', 'netIncome', 'parentNetIncome'].includes(row.id) && row.original).map(row => row.statement))],
  periodStatements: Object.keys(saved.statement?.incomePeriods ?? {}),
})
const extras = Object.fromEntries((await Promise.all(files.flatMap(name => {
  const match = /^([0-9A-Z]{6})-extras\.json$/.exec(name)
  return match ? [json(name).then(saved => [match[1], saved])] : []
}))))
const describeExtras = saved => saved ? { shares: saved.statement?.shares ?? null, dividends: Boolean(saved.statement?.dividends),
  treasury: Boolean(saved.statement?.treasury), savedAt: iso(saved.savedAt) } : null
const annual = snapshots.filter(item => !item.interim), interim = snapshots.filter(item => item.interim)
const available = list => list.filter(item => item.saved.statement?.status === 'available')
const symbolCount = list => new Set(list.map(item => item.symbol)).size
const interimRows = interim.map(item => ({ symbol: item.symbol, ...describe(item) })).sort((a, b) => a.symbol.localeCompare(b.symbol))
const latestInterim = interimRows.filter(row => row.status === 'available').sort((a, b) => (b.fiscalEnd ?? '').localeCompare(a.fiscalEnd ?? ''))[0]
const reports = Object.values(filings.corps ?? {}).flatMap(corp => Object.values(corp))

console.log(JSON.stringify({
  queueFile: queue.error ?? 'present', budgetFile: budget.error ?? 'present',
  items: items.length, states: count(items, ([, item]) => item.state), progress: count(items, ([, item]) => item.progress),
  collections: count(items, ([, item]) => item.kind), errors: count(items, ([, item]) => item.lastError),
  pausedUntil: iso(queue.pausedUntil || NaN),
  requestsLast24h: (budget.stamps ?? []).filter(stamp => Date.now() - stamp < 86_400_000).length,
  requestsByKind: count((budget.stamps ?? []).map((stamp, index) => [stamp, budget.kinds?.[index] ?? 'unlabelled']).filter(([stamp]) => Date.now() - stamp < 86_400_000), row => row[1]),
  // lastScanComplete null: written before this field existed, or no scan yet.
  filingCheck: filings.error ?? { checkedThrough: filings.cursor ?? null, lastAttemptAt: iso(filings.lastAttemptAt), lastSuccessAt: iso(filings.lastSuccessAt),
    lastScanComplete: filings.lastScanComplete ?? null, changedReports: reports.length, applied: reports.filter(item => item.status === 'applied').length,
    pending: reports.filter(item => item.status === 'pending').length, unapplied: reports.filter(item => item.status === 'unapplied').length },
  annualSymbols: symbolCount(available(annual)), interimSymbols: symbolCount(available(interim)),
  interimChecked: interim.length, extrasSymbols: Object.keys(extras).length, unreadableSnapshots: snapshots.filter(item => item.saved.error).map(item => item.file),
  latestInterim: latestInterim ? { year: latestInterim.year, period: latestInterim.period, fiscalEnd: latestInterim.fiscalEnd } : null,
  interim: interimRows,
  targets: targets.map(symbol => ({ symbol, queue: queue.items?.[symbol] ?? null,
    snapshots: annual.filter(item => item.symbol === symbol).map(item => ({ ...describe(item), ...periodEvidence(item), mapping: item.saved.mapping?.status ?? null })),
    extras: describeExtras(extras[symbol]),
    interim: interimRows.find(row => row.symbol === symbol) ?? null })),
}, null, 1))
