#!/usr/bin/env node
// Read-only view of the persisted DART collection queue, request budget and saved financial snapshots.
// Makes no network call and writes nothing. Run on the API server:
// Deployed default when the variable is unset: /opt/finance-dashboard/vps-api/.dart-cache
//   sudo bash -c 'set -a; . /etc/finance-dashboard/api.env; set +a; node ops/dart/queue-status.mjs "$DART_FINANCIAL_CACHE_DIR"'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Same default as the API when DART_FINANCIAL_CACHE_DIR is unset or empty. Pass the deployed path when run from a checkout.
const root = process.argv[2] || fileURLToPath(new URL('../../vps-api/.dart-cache/', import.meta.url))
// 대원전선, 두산에너빌리티, 지니언스, 파수, 현대해상
const targets = process.argv.length > 3 ? process.argv.slice(3) : ['006340', '034020', '263860', '150900', '001450']
const files = await readdir(root)
const json = async name => { try { return JSON.parse(await readFile(join(root, name), 'utf8')) } catch (error) { return { error: error.code ?? 'UNREADABLE' } } }
const queue = await json('.queue-state.json'), budget = await json('.request-budget.json')
const filings = await json('.filing-state.json')
const reports = Object.values(filings.corps ?? {}).flatMap(corp => Object.values(corp))
const items = Object.entries(queue.items ?? {})
const count = pick => items.reduce((out, [, item]) => { const key = pick(item); if (key) out[key] = (out[key] ?? 0) + 1; return out }, {})
const snapshots = files.filter(name => /^[0-9A-Z]{6}-[0-2]\.json$/.test(name))
const symbols = await Promise.all(targets.map(async symbol => ({ symbol, queue: queue.items?.[symbol] ?? null,
  snapshots: await Promise.all(snapshots.filter(name => name.startsWith(symbol + '-')).map(async name => {
    const saved = await json(name)
    return { year: saved.year ?? null, savedAt: saved.savedAt ? new Date(saved.savedAt).toISOString() : null, mapping: saved.mapping?.status ?? saved.error ?? null }
  })) })))
console.log(JSON.stringify({
  queueFile: queue.error ?? 'present', budgetFile: budget.error ?? 'present',
  filingCheck: filings.error ?? { checkedThrough: filings.cursor, lastSuccessAt: filings.lastSuccessAt ? new Date(filings.lastSuccessAt).toISOString() : null,
    pending: reports.filter(item => item.status === 'pending').length, unapplied: reports.filter(item => item.status === 'unapplied').length },
  collections: count(item => item.kind),
  items: items.length, states: count(item => item.state), progress: count(item => item.progress), errors: count(item => item.lastError),
  pausedUntil: queue.pausedUntil ? new Date(queue.pausedUntil).toISOString() : null,
  requestsLast24h: (budget.stamps ?? []).filter(stamp => Date.now() - stamp < 86_400_000).length,
  requestsByKind: (budget.kinds ?? []).reduce((out, kind, index) => Date.now() - budget.stamps[index] < 86_400_000 ? { ...out, [kind]: (out[kind] ?? 0) + 1 } : out, {}),
  symbolsWithSnapshot: new Set(snapshots.map(name => name.slice(0, 6))).size, targets: symbols,
}, null, 1))
