import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { dartFiscalDates, prepareDartAccounts } from './dart-accounts-provider.mjs'
import { classifyPeriodicReport, interimCodes, kstDay } from './dart-filing-watch-provider.mjs'
import { buildInterim } from './dart-interim-provider.mjs'
import { parseDividends, parseTreasury, readShareCounts } from './dart-shareholder-provider.mjs'
import { isDay, ProviderError } from './public-provider.mjs'
import { segmentsFromXbrlZip } from './dart-segments-provider.mjs'

const sample = new Map([
  ['005930', 'non-financial'],
  ['373220', 'non-financial'], ['263860', 'non-financial'], ['150900', 'non-financial'], ['001450', 'financial-insurance'],
])
const version = 1
const maxFileBytes = 128 * 1024
const dayMs = 86_400_000
const annualCode = '11011'
// Bump when share counts are read differently, so a stored failure is tried once more. A stored count is kept.
const shareRule = 2
// Unchanged filings are not re-collected daily. These are the backstops when filing checks cannot confirm freshness.
const unconfirmedMs = 30 * dayMs
const maximumAgeMs = 180 * dayMs
const staleMs = 14 * dayMs
const sectorTtlMs = 180 * dayMs

export function dartIssueMapping(issue, companies, observedAt) {
  const matches = issue ? companies.filter(company => company.ticker === issue.symbol) : []
  const ids = new Set(matches.map(company => company.id))
  const company = ids.size === 1 && matches.every(candidate => candidate.name === matches[0].name) ? matches[0] : null
  return {
    issue, issuer: company ? { corpCode: company.id, name: company.name } : null,
    source: company ? 'KRX + OpenDART corpCode.xml (exact stock code)' : null,
    issueAsOf: issue?.asOf ?? null, verifiedAt: company ? observedAt : null, status: company ? 'exact-code' : 'unverified',
    reason: company ? null : !issue ? 'krx-issue-unavailable' : matches.length ? 'ambiguous-corp-code' : 'no-exact-code',
    sector: issue ? sample.get(issue.symbol) ?? null : null,
  }
}

function dayFromReceipt(receipt) {
  const date = receipt.slice(0, 8).replace(/^(....)(..)(..)$/, '$1-$2-$3')
  return isDay(date) ? date : null
}

async function readSnapshot(path, year, openFile) {
  try {
    const file = await openFile(path, 'r')
    try {
      const bytes = Buffer.alloc(maxFileBytes + 1)
      let length = 0
      for (;;) {
        const { bytesRead } = await file.read(bytes, length, bytes.length - length, null)
        length += bytesRead
        if (length > maxFileBytes) return null
        if (!bytesRead) break
      }
      const saved = JSON.parse(bytes.toString('utf8', 0, length))
      return saved?.version === version && (Array.isArray(year) ? year.includes(saved.year) : saved.year === year) &&
        Number.isFinite(saved.savedAt) && ['available', 'not-provided'].includes(saved.statement?.status) &&
        saved.statement.year === saved.year && Array.isArray(saved.statement.accounts) ? saved : null
    } finally {
      await file.close()
    }
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

function financialCache(root, cacheFs = { mkdir, open, rename, unlink },
  logCacheError = entry => console.warn(JSON.stringify(entry))) {
  async function cacheOperation(stage, operation) {
    try {
      return await operation()
    } catch (error) {
      const osCode = typeof error?.code === 'string' && /^E[A-Z0-9_]{1,31}$/.test(error.code) ? error.code : 'UNKNOWN'
      logCacheError({ event: 'dart-financial-cache-error', stage, osCode })
      throw new ProviderError(503, 'DART_FINANCIAL_CACHE_UNAVAILABLE')
    }
  }

  async function writeTemporary(path, bytes, destination) {
    await cacheOperation('temporary-write', async () => {
      // Track exclusive creation separately so a failed open cannot remove another file.
      const file = await cacheFs.open(path, 'wx', 0o600)
      try {
        try {
          await file.writeFile(bytes)
          await file.sync()
        } finally {
          await file.close()
        }
      } catch (error) {
        await cacheFs.unlink(path).catch(() => {})
        throw error
      }
    })
    if (!destination) {
      await cacheOperation('temporary-cleanup', () => cacheFs.unlink(path))
      return
    }
    try {
      await cacheOperation('rename', () => cacheFs.rename(path, destination))
    } catch (error) {
      await cacheFs.unlink(path).catch(() => {})
      throw error
    }
  }

  async function saveSnapshot(path, snapshot) {
    const bytes = JSON.stringify(snapshot)
    if (Buffer.byteLength(bytes) > maxFileBytes) throw new ProviderError(502, 'DART_FINANCIAL_SNAPSHOT_TOO_LARGE')
    await writeTemporary(path + '.' + randomUUID() + '.tmp', bytes, path)
  }

  async function prepare() {
    await cacheOperation('directory-prepare', () => cacheFs.mkdir(root, { recursive: true, mode: 0o700 }))
    await writeTemporary(join(root, '.probe-' + randomUUID() + '.tmp'), '1')
  }

  const read = (path, year) => cacheOperation('read', () => readSnapshot(path, year, cacheFs.open))
  return { prepare, read, saveSnapshot }
}

export const verifyDartFinancialCache = root => financialCache(root).prepare()

// KSIC division 64-66 is 금융 및 보험업. The code comes from OPEN DART company.json (induty_code), never from the ticker.
export function sectorFromIndustryCode(code) {
  if (typeof code !== 'string' || !/^\d{2,6}$/.test(code.trim())) return null
  return ['64', '65', '66'].includes(code.trim().slice(0, 2)) ? 'financial-insurance' : 'non-financial'
}

export function createDartFinancialCollector({ root, issueFor, catalog, requestRows, requestFile, requestCompany, budget, clock, source, cacheFs, logCacheError, filings: filingState }) {
  const { prepare, read, saveSnapshot } = financialCache(root, cacheFs, logCacheError)
  let running
  const requests = []
  const annualPath = (symbol, year) => join(root, symbol + '-' + (Number(year) % 3) + '.json')
  const interimPath = symbol => join(root, symbol + '-interim.json')
  const extrasPath = symbol => join(root, symbol + '-extras.json')
  async function request(path, params, kind = 'statement', load = requestRows) {
    for (let attempt = 0; ; attempt++) {
      const now = clock()
      while (requests.length && now - requests[0] >= dayMs) requests.shift()
      // A persistent budget (if supplied) replaces the in-memory counter so a restart cannot reset the project's own daily limit.
      if (budget ? !budget.take(now, attempt ? 'retry' : kind) : requests.length >= 100) throw new ProviderError(503, 'DART_FINANCIAL_BUDGET_EXHAUSTED')
      if (!budget) requests.push(now)
      try {
        return await load(path, params)
      } catch (error) {
        if (attempt || !['PROVIDER_TIMEOUT', 'DART_UPSTREAM_TRANSIENT'].includes(error.code)) throw error
        // The provider's shared limiter supplies the minimum interval before retry.
      }
    }
  }

  // One filing index per issuer replaces a metadata lookup per report.
  const filingIndex = (corpCode, year) => request('list.json', { corp_code: corpCode, bgn_de: (year - 3) + '0101',
    end_de: kstDay(clock()).replaceAll('-', ''), pblntf_ty: 'A', last_reprt_at: 'N', page_count: '100' }, 'filing-index')

  async function collectReport(corpCode, stockCode, year, reportCode, indexRows) {
    const period = reportCode === annualCode ? 'annual' : interimCodes[reportCode]
    const params = { corp_code: corpCode, bsns_year: year, reprt_code: reportCode }
    let scope = 'CFS'
    let rows = await request('fnlttSinglAcntAll.json', { ...params, fs_div: scope })
    if (!rows.length) {
      scope = 'OFS'
      rows = await request('fnlttSinglAcntAll.json', { ...params, fs_div: scope })
    }
    const report = { year, period, reportCode, accountingStandard: null, source }
    if (!rows.length) return { ...report, collectedAt: new Date(clock()).toISOString(), status: 'not-provided', scope: null, scopeReason: 'both-unavailable',
      receipt: null, fiscalEnd: null, accounts: [], reason: 'no-report' }

    const prepared = prepareDartAccounts(rows, { corpCode, year, period, reportCode, scope })
    const hint = dayFromReceipt(prepared.receipt)
    const compact = hint?.replaceAll('-', '')
    const index = await indexRows()
    const listed = index.some(row => row?.rcept_no === prepared.receipt)
    const filings = listed ? index : hint ? await request('list.json', { corp_code: corpCode, bgn_de: compact, end_de: compact,
      pblntf_ty: 'A', last_reprt_at: 'N', page_count: '100' }, 'filing-index') : []
    const filing = filings.find(row => row?.rcept_no === prepared.receipt && row.corp_code === corpCode &&
      typeof row.rcept_dt === 'string' && /^\d{8}$/.test(row.rcept_dt) && dayFromReceipt(row.rcept_dt) === hint)
    const particulars = await request('fnlttSinglAcnt.json', params, 'period')
    const { fiscalEnd, incomePeriods } = dartFiscalDates(particulars, { receipt: prepared.receipt, stockCode, year, reportCode, scope })
    const normalized = prepared.normalize({ fiscalEnd, incomePeriods })
    const name = typeof filing?.report_nm === 'string' ? filing.report_nm : null
    return { ...report, collectedAt: new Date(clock()).toISOString(), status: 'available', scope, scopeReason: scope === 'CFS' ? 'consolidated' : 'consolidated-unavailable',
      fiscalEnd, incomePeriods, receipt: { id: normalized.receipt, filedAt: filing ? dayFromReceipt(filing.rcept_dt) : null,
        amendment: name === null ? 'unverified' : /정정/.test(name) ? 'amended' : 'as-filed',
        title: name, url: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=' + normalized.receipt },
      accounts: normalized.accounts, rowCount: normalized.rowCount, earlierReceipts: normalized.earlierReceipts,
      reason: !filing || !fiscalEnd ? 'report-metadata-incomplete' : null }
  }

  const sameListing = (saved, corpCode, issue) => saved?.corpCode === corpCode && clock() >= saved.savedAt &&
    (!saved.mapping || (saved.mapping.issue?.isin === issue.isin && saved.mapping.issue?.market === issue.market &&
    saved.mapping.issue?.shareClass === issue.shareClass))

  async function collect(symbol, years) {
    const cached = new Map()
    // Preflight the cache first so a broken cache never dispatches provider requests.
    await prepare()
    await filingState?.load()
    for (const year of years) cached.set(year, await read(annualPath(symbol, year), year))
    const issue = await issueFor(symbol)
    const mapping = dartIssueMapping(issue, issue ? await catalog() : [], new Date(clock()).toISOString())
    // Only an exact KRX-stock-code to DART-corp-code mapping may be collected; nothing else is guessed.
    if (!mapping.issuer) return { mapping, years: [], progress: { status: 'identity-only' } }
    const { corpCode } = mapping.issuer
    const usable = year => sameListing(cached.get(year), corpCode, issue) ? cached.get(year) : null
    const initial = !years.some(usable)
    const confirmed = filingState?.healthy() ?? false
    const expired = saved => clock() - saved.savedAt >= (confirmed ? maximumAgeMs : unconfirmedMs)
    const due = (year, code) => filingState?.due(corpCode, year, code) ?? false
    // The newest business year is requested only once its annual report is known to exist (or on first collection),
    // so a new calendar year never overwrites the oldest valid slot with an empty result.
    const wanted = new Set(years.filter(year => {
      const saved = usable(year)
      if (saved) return due(year, annualCode) || expired(saved)
      return initial || year !== years[0] || due(year, annualCode) || !confirmed
    }))
    const savedInterim = await read(interimPath(symbol), [String(Number(years[0]) + 1), years[0], '0'])
    const interim = sameListing(savedInterim, corpCode, issue) ? savedInterim : null
    const interimDue = Object.keys(interimCodes).some(code => [String(Number(years[0]) + 1), years[0]].some(year => due(year, code)))
    const interimWanted = !interim || interimDue || expired(interim)
    const kind = initial ? 'initial' : [...wanted].some(year => due(year, annualCode)) || interimDue ? 'filing' : wanted.size || interimWanted ? 'fallback' : 'cached'

    const previousSector = years.map(year => cached.get(year)).find(saved => saved?.corpCode === corpCode && saved.mapping?.sectorEvidence)?.mapping
    if (previousSector && clock() - Date.parse(previousSector.sectorEvidence.collectedAt) < sectorTtlMs) {
      mapping.sector = previousSector.sector; mapping.sectorEvidence = previousSector.sectorEvidence
    } else if (requestCompany && !sample.has(symbol) && wanted.size) {
      try {
        if (budget && !budget.take(clock(), 'company')) throw new ProviderError(503, 'DART_FINANCIAL_BUDGET_EXHAUSTED')
        const company = await requestCompany(corpCode)
        const sector = sectorFromIndustryCode(company?.induty_code)
        if (sector) { mapping.sector = sector; mapping.sectorEvidence = { source: 'OPEN DART company.json induty_code', code: String(company.induty_code).trim(), collectedAt: new Date(clock()).toISOString() } }
      } catch (error) {
        if (error?.code === 'DART_FINANCIAL_BUDGET_EXHAUSTED') throw error
        // Classification stays at the existing (possibly null) value; sector-dependent metrics remain unverified.
      }
    }

    const results = []
    let index
    const indexRows = async () => index ??= await filingIndex(corpCode, Number(years[0]) + 1)
    for (const year of years) {
      const saved = usable(year)
      if (!wanted.has(year)) {
        if (saved) results.push({ ...saved.statement, cache: 'hit' })
        continue
      }
      try {
        const statement = await collectReport(corpCode, symbol, year, annualCode, indexRows)
        const existing = await read(annualPath(symbol, year), [String(year), String(Number(year) - 3)])
        // An empty answer never replaces a stored statement (this year's or the older one sharing the slot).
        if (statement.status === 'available' || existing?.statement.status !== 'available')
          await saveSnapshot(annualPath(symbol, year), { version, corpCode, year, savedAt: clock(), mapping, statement })
        filingState?.settle(corpCode, year, annualCode, statement.receipt?.id)
        results.push(statement.status !== 'available' && saved?.statement.status === 'available'
          ? { ...saved.statement, cache: 'hit' } : { ...statement, cache: 'updated' })
      } catch (error) {
        await filingState?.save()
        if (!(error instanceof ProviderError) || !results.length) throw error
        return { mapping, years: results, progress: { status: 'partial', failedYear: year, reason: error.code, kind } }
      }
    }
    if (interimWanted) {
      try {
        await collectInterim(symbol, corpCode, mapping, results, indexRows, interim)
      } catch (error) {
        await filingState?.save()
        if (!(error instanceof ProviderError)) throw error
        return { mapping, years: results, progress: { status: 'partial', failedYear: 'interim', reason: error.code, kind } }
      }
    }
    try {
      await collectExtras(symbol, corpCode, mapping, results, expired)
    } catch (error) {
      // Share counts and dividends are supplementary: only a spent budget stops the queue; other errors retry next time.
      if (!(error instanceof ProviderError)) throw error
      if (['DART_FINANCIAL_BUDGET_EXHAUSTED', 'DART_PROVIDER_LIMITED'].includes(error.code)) {
        await filingState?.save()
        return { mapping, years: results, progress: { status: 'partial', failedYear: 'extras', reason: error.code, kind } }
      }
    }
    // Filings this collection does not cover (older years, unsupported periods) back off and eventually stop.
    filingState?.defer(corpCode)
    await filingState?.save()
    return { mapping, years: results, progress: { status: 'complete', kind } }
  }

  // Only the newest interim report that follows the newest annual report is stored, in its own file.
  async function collectInterim(symbol, corpCode, mapping, annual, indexRows, saved) {
    const index = await indexRows()
    const month = annual.find(report => report.fiscalEnd)?.fiscalEnd.slice(5, 7)
    const latestAnnual = annual.filter(report => report.status === 'available').map(report => report.year).sort().at(-1)
    const order = { '11013': 1, '11012': 2, '11014': 3 }
    const target = index.flatMap(row => {
      const report = classifyPeriodicReport(row?.report_nm, month)
      return report && report.reportCode !== annualCode && report.year > (latestAnnual ?? '9999') ? [report] : []
    }).sort((a, b) => b.year.localeCompare(a.year) || order[b.reportCode] - order[a.reportCode])[0]
    if (!target) {
      // Remember that nothing was available, so the next view does not ask again.
      await saveSnapshot(interimPath(symbol), { version, corpCode, year: '0', savedAt: clock(), mapping,
        statement: { year: '0', status: 'not-provided', accounts: [], reason: month === '12' ? 'no-newer-interim-report' : 'fiscal-year-end-unsupported' } })
      return
    }
    const statement = await collectReport(corpCode, symbol, target.year, target.reportCode, indexRows)
    filingState?.settle(corpCode, target.year, target.reportCode, statement.receipt?.id)
    if (statement.status !== 'available' && saved?.statement.status === 'available') return
    await saveSnapshot(interimPath(symbol), { version, corpCode, year: target.year, savedAt: clock(), mapping, statement })
  }

  // Share counts follow the newest periodic report that carries the share table; dividends and treasury stock follow
  // the newest annual report. Nothing is requested again while those receipts are unchanged.
  async function collectExtras(symbol, corpCode, mapping, annual, expired) {
    const latest = annual.filter(report => report.status === 'available' && report.receipt?.id)
      .sort((a, b) => b.year.localeCompare(a.year))[0]
    if (!latest) return
    const thisYear = Number(kstDay(clock()).slice(0, 4))
    const stored = await read(interimPath(symbol), [String(thisYear), String(thisYear - 1)])
    const interim = stored?.corpCode === corpCode && stored.statement.fiscalEnd > latest.fiscalEnd ? stored.statement : null
    const newest = interim ?? latest
    const previous = await read(extrasPath(symbol), [String(thisYear), String(thisYear - 1), String(thisYear - 2), String(thisYear - 3)])
    const saved = previous?.corpCode === corpCode && !expired(previous) ? previous.statement : null
    const sameAnnual = saved?.annualReceipt === latest.receipt.id
    const sameShares = sameAnnual && saved.sharesReceipt === newest.receipt?.id && (saved.shares || saved.sharesRule === shareRule)
    // Each part keeps its own saved value while its source receipt is unchanged, so adding segments to an existing cache
    // costs one request, not a re-collection of every part.
    const sameSegments = sameAnnual && saved.segments?.receipt === latest.receipt.id
    if (sameShares && sameSegments) return
    const params = report => ({ corp_code: corpCode, bsns_year: report.year, reprt_code: report.reportCode })
    // Only a report that leaves the table out is passed over; a table that cannot be verified stops here.
    // An older count is still used only if it equals today's KRX listed shares (issuer coverage checks that).
    const sources = !interim ? [latest] : [interim,
      ...(interim.reportCode === '11014' ? [{ year: interim.year, reportCode: '11012' }] : []), latest]
    let shares = sameShares ? saved.shares : undefined, sharesReason = sameShares ? (saved.sharesStatus === 'collected' ? undefined : saved.sharesStatus) : undefined
    for (const report of sameShares ? [] : sources) {
      ({ shares, reason: sharesReason } = readShareCounts(await request('stockTotqySttus.json', params(report), 'shares'), corpCode))
      if (sharesReason !== 'not-published') break
    }
    const segments = sameSegments ? saved.segments : await collectSegments(latest)
    const dividends = sameAnnual ? saved.dividends : parseDividends(await request('alotMatter.json', params(latest), 'shareholder'), corpCode, latest.year)
    const treasury = sameAnnual ? saved.treasury : parseTreasury(await request('tesstkAcqsDspsSttus.json', params(latest), 'shareholder'), corpCode, latest.year)
    await saveSnapshot(extrasPath(symbol), { version, corpCode, year: latest.year, savedAt: clock(), mapping,
      statement: { year: latest.year, status: 'available', accounts: [], annualReceipt: latest.receipt.id,
        sharesReceipt: newest.receipt?.id ?? null, sharesRule: shareRule, sharesStatus: sharesReason ?? 'collected',
        shares, dividends, treasury, ...(segments && { segments }) } })
  }

  // Operating-segment revenue (or product revenue disaggregation) from the annual report's filed XBRL. Only the parsed
  // rows are stored, never the archive. "not-provided" is kept until a new annual report arrives; a transport failure
  // stores nothing, so the next collection tries again. Budget exhaustion still stops the whole collection.
  async function collectSegments(report) {
    if (!requestFile) return null
    const base = { receipt: report.receipt.id, filedAt: report.receipt.filedAt ?? null, year: report.year, fiscalEnd: report.fiscalEnd ?? null }
    let archive
    try {
      archive = await request('fnlttXbrl.xml', { rcept_no: report.receipt.id, reprt_code: annualCode }, 'segments', requestFile)
    } catch (error) {
      if (error?.code === 'DART_FINANCIAL_BUDGET_EXHAUSTED' || error?.code === 'DART_PROVIDER_LIMITED') throw error
      // An archive over the client's size limit (reported as an invalid response) or a malformed body fails the same way
      // every time for this receipt: remember it like an unreadable file instead of paying for it on every collection.
      if (['PROVIDER_RESPONSE_TOO_LARGE', 'INVALID_PROVIDER_RESPONSE'].includes(error?.code)) return { ...base, status: 'unreadable' }
      return null
    }
    if (!archive) return { ...base, status: 'not-provided' }
    let periods
    try { periods = segmentsFromXbrlZip(archive) } catch { return { ...base, status: 'unreadable' } }
    return periods.length ? { ...base, status: 'available', periods: periods.slice(0, 2) } : { ...base, status: 'not-provided' }
  }

  const run = async symbol => {
    if (running?.symbol === symbol) return running.promise
    if (running) throw new ProviderError(503, 'DART_FINANCIAL_COLLECTION_BUSY')
    const year = Number(new Date(clock() + 9 * 3600_000).toISOString().slice(0, 4))
    const years = [year - 1, year - 2, year - 3].filter(value => value >= 2015).map(String)
    const promise = collect(symbol, years).finally(() => { running = undefined })
    running = { symbol, promise }
    return promise
  }

  run.readCached = async (symbol, evaluationDate) => {
    const currentIssue = await issueFor(symbol, evaluationDate)
    if (!currentIssue || !isDay(currentIssue.asOf) || currentIssue.asOf > evaluationDate) return { mapping: null, years: [] }
    const snapshots = []
    for (let slot = 0; slot < 3; slot++) {
      const path = join(root, symbol + '-' + slot + '.json')
      const fileYear = Number(evaluationDate.slice(0, 4))
      // Includes the fourth year back: it stays in its slot until the new year's annual report is filed.
      const expected = [fileYear, fileYear - 1, fileYear - 2, fileYear - 3, fileYear - 4]
      // The rolling cache has three slots. Validate the envelope before using any contents.
      const saved = await read(path, expected.filter(year => year % 3 === slot).map(String))
      if (saved) snapshots.push(saved)
    }
    const sameIssue = saved => saved.mapping?.status === 'exact-code' && saved.corpCode === saved.mapping.issuer?.corpCode &&
      saved.mapping.issue?.symbol === symbol && saved.mapping.issue?.market === currentIssue.market &&
      saved.mapping.issue?.isin && saved.mapping.issue.isin === currentIssue.isin &&
      saved.mapping.issue.shareClass === currentIssue.shareClass &&
      isDay(saved.mapping.issueAsOf) && saved.mapping.issueAsOf <= evaluationDate && saved.savedAt <= clock()
    const verified = snapshots.filter(sameIssue).sort((a, b) => b.savedAt - a.savedAt)
    const candidate = verified[0]
    if (!candidate) return { mapping: { ...dartIssueMapping(currentIssue, [], null),
      reason: snapshots.length ? 'snapshot-identity-unverified' : 'financial-snapshot-unavailable' }, years: [] }
    if (verified.some(saved => saved.corpCode !== candidate.corpCode)) return {
      mapping: { ...dartIssueMapping(currentIssue, [], null), reason: 'conflicting-snapshot-issuers' }, years: [],
    }
    await filingState?.load()
    const savedInterim = await read(interimPath(symbol), [evaluationDate.slice(0, 4), String(Number(evaluationDate.slice(0, 4)) - 1)])
    // Stale means a newer filing is waiting, or neither a collection nor a filing check has confirmed it recently.
    const stale = saved => (filingState?.entry(saved.corpCode, saved.year, annualCode)?.status === 'pending') ||
      clock() - Math.max(saved.savedAt, filingState?.lastSuccessAt ?? 0) >= staleMs
    // Snapshots saved by an earlier collector carry the source as a bare label ("OpenDART"). Reports always come from
    // this collector's OPEN DART source, so an old label is read as that source rather than rejected downstream.
    const legacySource = report => typeof report?.source === 'string' && source && typeof source === 'object' ? { ...report, source } : report
    const years = verified.map(saved => ({ ...legacySource(saved.statement), issuerCorpCode: saved.corpCode, sourceVersion: saved.version, snapshotStale: stale(saved) }))
    // An interim report is dropped once an annual report covering the same or a later period is stored.
    const superseded = years.some(report => report.status === 'available' && report.fiscalEnd >= savedInterim?.statement.fiscalEnd)
    // Every case without an interim block says why, so the screen can explain it.
    const filedAt = savedInterim?.statement.receipt?.filedAt
    const missing = !savedInterim ? 'not-collected'
      : !sameIssue(savedInterim) || savedInterim.corpCode !== candidate.corpCode ? 'identity-unverified'
        : savedInterim.statement.status !== 'available' ? savedInterim.statement.reason ?? 'no-newer-interim-report'
          : superseded ? 'superseded-by-annual' : !filedAt ? 'filing-date-unverified'
            : filedAt > evaluationDate ? 'filed-after-evaluation-date' : null
    const interim = missing ? null : buildInterim(legacySource(savedInterim.statement), years)
    const interimStatus = missing ?? (interim?.metrics.length ? null : 'no-income-accounts')
    const evaluationYear = Number(evaluationDate.slice(0, 4))
    const extras = await read(extrasPath(symbol), [0, 1, 2, 3].map(offset => String(evaluationYear - offset)))
    const asOf = item => item && item.publishedOn <= evaluationDate ? item : null
    const shareholder = extras && sameIssue(extras) && extras.corpCode === candidate.corpCode ? {
      shares: asOf(extras.statement.shares) && { ...extras.statement.shares, corpCode: extras.corpCode },
      dividends: asOf(extras.statement.dividends), treasury: asOf(extras.statement.treasury),
      sharesStatus: extras.statement.sharesStatus ?? (extras.statement.shares ? 'collected' : 'not-recorded') } : null
    const filedSegments = shareholder && extras.statement.segments
    const segments = filedSegments && (!filedSegments.filedAt || filedSegments.filedAt <= evaluationDate) ? filedSegments : null
    return { mapping: candidate.mapping, years, ...(interim && !interimStatus && { interim }),
      ...(interimStatus && { interimStatus }), ...(shareholder && { shareholder }), ...(segments && { segments }) }
  }

  // Issuers that already have cached statements: the set the filing scan watches.
  run.tracked = async () => {
    await prepare()
    const out = new Map()
    for (const name of await (cacheFs?.readdir ?? readdir)(root)) {
      const match = /^([0-9A-Z]{6})-(?:[0-2]|interim)\.json$/.exec(name)
      if (!match) continue
      let saved
      for (let offset = 0; offset < 5 && !saved; offset++) {
        const year = Number(kstDay(clock()).slice(0, 4)) - offset
        saved = await read(join(root, name), [String(year), '0'])
      }
      if (!saved || saved.mapping?.status !== 'exact-code') continue
      const item = out.get(saved.corpCode) ?? { symbol: match[1], fiscalMonth: '12', receipts: {}, savedAt: saved.savedAt }
      if (saved.statement.fiscalEnd && !name.endsWith('interim.json')) item.fiscalMonth = saved.statement.fiscalEnd.slice(5, 7)
      if (saved.statement.receipt?.id) item.receipts[saved.year + '|' + saved.statement.reportCode] = saved.statement.receipt.id
      item.savedAt = Math.min(item.savedAt, saved.savedAt)
      out.set(saved.corpCode, item)
    }
    return out
  }
  return run

}
