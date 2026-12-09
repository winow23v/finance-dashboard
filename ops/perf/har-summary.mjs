#!/usr/bin/env node
// Summarises a browser HAR (Chrome DevTools > Network > Save all as HAR) of the dashboard for the API host.
// Usage: node ops/perf/har-summary.mjs capture.har [api-host-substring]
// Prints only paths, counts and timings. Query strings, headers, cookies and bodies are never read or printed.
import { readFileSync } from 'node:fs'

export function summarise(har, host = '/api/v1/') {
  const rows = (har.log?.entries ?? []).map(entry => {
    const url = new URL(entry.request.url)
    return { method: entry.request.method, path: url.pathname, status: entry.response.status, start: Date.parse(entry.startedDateTime),
      wait: Math.max(0, entry.timings?.wait ?? 0), total: Math.max(0, entry.time ?? 0), fromCache: entry._fromCache === 'memory' || entry._fromCache === 'disk' }
  }).filter(row => row.path.includes(host))
  const origin = Math.min(...rows.map(row => row.start))
  const groups = new Map()
  for (const row of rows) {
    const key = row.method + ' ' + row.path.replace(/\/[0-9A-Z]{6}(?=\/|$)/g, '/:symbol')
    const group = groups.get(key) ?? []
    group.push(row); groups.set(key, group)
  }
  const median = values => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0 }
  const endpoints = [...groups].map(([key, list]) => ({
    endpoint: key, count: list.length, failures: list.filter(row => row.status >= 400 || row.status === 0).length,
    medianWaitMs: Math.round(median(list.map(row => row.wait))), maxTotalMs: Math.round(Math.max(...list.map(row => row.total))),
    firstAtMs: Math.min(...list.map(row => row.start)) - origin,
  })).sort((a, b) => b.count - a.count || b.medianWaitMs - a.medianWaitMs)
  // Requests that started while an earlier one on the same page had already finished: a chain, not parallel work.
  const ordered = [...rows].sort((a, b) => a.start - b.start)
  let chained = 0
  for (const [index, row] of ordered.entries()) if (index && row.start >= ordered[index - 1].start + ordered[index - 1].total) chained++
  return { requests: rows.length, repeated: endpoints.filter(item => item.count > 1), endpoints,
    cheapestAuthenticatedWaitMs: Math.round(Math.min(...rows.filter(row => row.status < 400 && !row.fromCache).map(row => row.wait))),
    serialStarts: chained }
}

if (process.argv[1]?.endsWith('har-summary.mjs') && process.argv[2]) {
  const result = summarise(JSON.parse(readFileSync(process.argv[2], 'utf8')), process.argv[3])
  console.log('requests', result.requests, '| started only after the previous one finished:', result.serialStarts,
    '| lowest server wait (a trivial endpoint shows the fixed cost per call):', result.cheapestAuthenticatedWaitMs, 'ms')
  console.table(result.endpoints.map(({ endpoint, count, failures, medianWaitMs, maxTotalMs, firstAtMs }) => ({ endpoint, count, failures, medianWaitMs, maxTotalMs, firstAtMs })))
}
