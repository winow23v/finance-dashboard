import { isDay } from './public-provider.mjs'

// Filing-driven refresh for the existing DART collection queue. One list.json scan (no corp_code) covers every
// tracked issuer. State is keyed on the receipt number seen in the filing LIST, so a correction that does not
// change the statements, or a statement API that lags the list, cannot loop.
const dayMs = 86_400_000
export const interimCodes = { '11013': 'q1', '11012': 'half', '11014': 'q3' }
const retryMs = [6, 12, 24, 48, 96].map(hours => hours * 3_600_000)
const maxScanDays = 85          // list.json without corp_code is limited to three months
export const healthyMs = 7 * dayMs
export const kstDay = time => new Date(time + 9 * 3_600_000).toISOString().slice(0, 10)
const compact = day => day.replaceAll('-', '')
const dashed = value => typeof value === 'string' && /^\d{8}$/.test(value) ? value.replace(/^(....)(..)(..)$/, '$1-$2-$3') : ''

// Only December fiscal years are classified: for other year-ends the business year is not guessed.
export function classifyPeriodicReport(name, fiscalMonth = '12') {
  const match = /^\s*(?:\[[^\]]*\]\s*)*(사업|반기|분기)보고서\s*\((\d{4})\.(\d{2})\)\s*$/.exec(name ?? '')
  if (!match || fiscalMonth !== '12') return null
  const [, kind, year, month] = match
  const reportCode = kind === '사업' ? month === '12' && '11011' : kind === '반기' ? month === '06' && '11012'
    : month === '03' ? '11013' : month === '09' && '11014'
  return reportCode ? { year, reportCode } : null
}

export function createFilingState({ store, clock = Date.now, onError = () => {} }) {
  let state = { version: 1, cursor: null, lastSuccessAt: null, corps: {} }
  let loading, saving = Promise.resolve()
  const load = () => loading ??= Promise.resolve(store?.load()).then(saved => {
    if (saved?.version === 1 && saved.corps && typeof saved.corps === 'object') state = saved
  })
  const save = () => (saving = saving.then(() => store?.save(state)).catch(onError))
  const entry = (corpCode, year, reportCode) => state.corps[corpCode]?.[year + '|' + reportCode]
  return {
    load, save,
    get cursor() { return state.cursor },
    set cursor(value) { state.cursor = value },
    get lastSuccessAt() { return state.lastSuccessAt },
    succeeded() { state.lastSuccessAt = clock() },
    attempted(complete) { state.lastAttemptAt = clock(); state.lastScanComplete = complete },
    healthy: () => state.lastSuccessAt !== null && clock() - state.lastSuccessAt < healthyMs,
    entry,
    // Returns true only for a receipt newer than anything seen for that issuer, year and report type.
    observe(corpCode, { year, reportCode }, receipt, appliedReceipt) {
      const known = entry(corpCode, year, reportCode)
      if (known && known.receipt >= receipt) return false
      const applied = typeof appliedReceipt === 'string' && appliedReceipt >= receipt
      ;(state.corps[corpCode] ??= {})[year + '|' + reportCode] = { receipt, status: applied ? 'applied' : 'pending', attempts: 0, nextAt: clock() }
      return !applied
    },
    due(corpCode, year, reportCode) {
      const known = entry(corpCode, year, reportCode)
      return known?.status === 'pending' && known.nextAt <= clock()
    },
    // Called after a re-collection with the receipt the statement API actually returned.
    settle(corpCode, year, reportCode, statementReceipt) {
      const known = entry(corpCode, year, reportCode)
      if (!known || known.status !== 'pending') return
      if (typeof statementReceipt === 'string' && statementReceipt >= known.receipt) known.status = 'applied'
      else if (known.attempts >= retryMs.length) known.status = 'unapplied'
      else known.nextAt = clock() + retryMs[known.attempts++]
    },
    defer(corpCode) {
      for (const [key, item] of Object.entries(state.corps[corpCode] ?? {}))
        if (item.status === 'pending' && item.nextAt <= clock()) this.settle(corpCode, ...key.split('|'), undefined)
    },
    pendingCorps: () => Object.entries(state.corps).filter(([, reports]) =>
      Object.values(reports).some(item => item.status === 'pending' && item.nextAt <= clock())).map(([corpCode]) => corpCode),
    status() {
      const counts = { pending: 0, applied: 0, unapplied: 0 }
      for (const reports of Object.values(state.corps)) for (const item of Object.values(reports)) counts[item.status] += 1
      return { checkedThrough: state.cursor, lastSuccessAt: state.lastSuccessAt ? new Date(state.lastSuccessAt).toISOString() : null,
        lastAttemptAt: state.lastAttemptAt ? new Date(state.lastAttemptAt).toISOString() : null, lastScanComplete: state.lastScanComplete ?? null,
        healthy: this.healthy(), filings: counts }
    },
  }
}

// tracked(): Map corpCode -> { symbol, fiscalMonth, receipts: { 'year|reportCode': receipt } } from the financial cache.
export function createFilingWatcher({ state, tracked, requestPage, enqueue, clock = Date.now, onEvent = () => {}, maxPages = 60 }) {
  let running
  async function scan() {
    await state.load()
    const issuers = await tracked()
    if (!issuers.size) return { scanned: 0, changed: 0 }
    const today = kstDay(clock())
    const earliest = kstDay(clock() - maxScanDays * dayMs)
    let begin = isDay(state.cursor) ? state.cursor : kstDay(Math.min(clock(), ...[...issuers.values()].map(item => item.savedAt ?? clock())))
    if (begin < earliest) { begin = earliest; onEvent({ event: 'filing-scan-gap' }) }
    let scanned = 0, changed = 0, complete = false
    const record = rows => {
      scanned += rows.length
      for (const row of rows) {
        const issuer = issuers.get(row?.corp_code)
        if (!issuer || !/^\d{14}$/.test(row.rcept_no ?? '')) continue
        const report = classifyPeriodicReport(row.report_nm, issuer.fiscalMonth)
        if (report && state.observe(row.corp_code, report, row.rcept_no, issuer.receipts[report.year + '|' + report.reportCode])) changed++
      }
    }
    const query = { bgn_de: compact(begin), end_de: compact(today), pblntf_ty: 'A', last_reprt_at: 'N', sort: 'date', sort_mth: 'asc', page_count: '100' }
    try {
      // Ascending by receipt date: every finished page lets the cursor advance without skipping anything.
      for (let page = 1; page <= maxPages; page++) {
        const { rows, totalPage } = await requestPage({ ...query, page_no: String(page) })
        record(rows)
        // Filing-deadline days have many pages. With few tracked issuers, asking per issuer is cheaper.
        if (page === 1 && totalPage > issuers.size + 1 && issuers.size < maxPages) {
          // Every page of every issuer must be read. A failure or a cut-off leaves the cursor where it was,
          // so the next run reads the same range again; receipts already recorded are not recorded twice.
          let truncated = false
          for (const corpCode of issuers.keys()) {
            let pages = 1
            for (let next = 1; next <= pages; next++) {
              if (next > maxPages) { truncated = true; break }
              const result = await requestPage({ ...query, corp_code: corpCode, page_no: String(next) })
              record(result.rows)
              pages = result.totalPage
            }
          }
          complete = !truncated
          break
        }
        const last = dashed(rows.at(-1)?.rcept_dt)
        if (isDay(last) && last > (state.cursor ?? '')) state.cursor = last
        if (page >= totalPage) { complete = true; break }
      }
      if (complete) { state.cursor = today; state.succeeded() }
    } finally {
      state.attempted(complete)
      await state.save()
      // Anything already recorded as changed is queued even when a later page failed.
      for (const corpCode of state.pendingCorps()) {
        const issuer = issuers.get(corpCode)
        if (issuer) enqueue(issuer.symbol)
      }
    }
    return { scanned, changed, complete }
  }
  return { run: () => running ??= scan().finally(() => { running = undefined }) }
}
