import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { normalizeKrxSymbol } from './krx-provider.mjs'
import { isDay } from './public-provider.mjs'

const maxBytes = 128 * 1024
const identity = ({ market, symbol, isin, shareClass }) => JSON.stringify([market, symbol, isin, shareClass])
const claimedSymbol = symbol => normalizeKrxSymbol(Number.isSafeInteger(symbol) ? String(symbol) : symbol)
const normalizedIsin = isin => typeof isin === 'string' ? isin.trim().toUpperCase() : ''
const domesticShareClass = new Set(['보통주', '우선주', '구형우선주', '신형우선주', '종류주권'])
const validIssue = issue => issue && ['KOSPI', 'KOSDAQ'].includes(issue.market) &&
  typeof issue.symbol === 'string' && /^[0-9A-Z]{6}$/.test(issue.symbol) &&
  typeof issue.isin === 'string' && /^KR[A-Z0-9]{10}$/.test(issue.isin) &&
  domesticShareClass.has(issue.shareClass) &&
  Number.isSafeInteger(issue.listedShares) && issue.listedShares > 0

// This operator-managed registry attests that the issue list is complete.
// Loading it does not verify a filing over the network or infer coverage from tickers.
export async function loadIssuerCoverage(filename) {
  if (!filename) return []
  let file
  try {
    file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await file.stat()
    if (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o022) || stat.size > maxBytes) return []
    const bytes = Buffer.alloc(maxBytes + 1)
    let used = 0
    while (used < bytes.length) {
      const result = await file.read(bytes, used, bytes.length - used, null)
      if (!result.bytesRead) break
      used += result.bytesRead
    }
    if (used > maxBytes) return []
    const registry = JSON.parse(bytes.toString('utf8', 0, used))
    return registry?.schemaVersion === 1 && Array.isArray(registry.issuers) ? registry.issuers : []
  } catch {
    return []
  } finally {
    await file?.close().catch(() => {})
  }
}

function activeClaim(entry, date) {
  return isDay(entry?.validFrom) && isDay(entry.validThrough) &&
    entry.validFrom <= date && date <= entry.validThrough
}

function validEvidence(entry) {
  const filing = entry.filing
  return typeof entry.corpCode === 'string' && /^\d{8}$/.test(entry.corpCode) &&
    typeof filing?.receiptId === 'string' && /^\d{14}$/.test(filing.receiptId) &&
    isDay(filing.publishedOn) && filing.receiptId.startsWith(filing.publishedOn.replaceAll('-', '')) &&
    isDay(entry.evidenceAsOf) && entry.evidenceAsOf <= filing.publishedOn &&
    filing.publishedOn <= entry.validFrom
}

function completeIssueSet(entry) {
  return ['included-in-domestic-shares', 'none-issued'].includes(entry.gdrTreatment) &&
    Array.isArray(entry.issues) && entry.issues.length > 0 && entry.issues.length <= 20 &&
    entry.issues.every(validIssue) &&
    new Set(entry.issues.map(issue => issue.isin)).size === entry.issues.length &&
    new Set(entry.issues.map(issue => issue.symbol)).size === entry.issues.length
}

function hasConflictingClaim(entry, active) {
  // A dated claim can conflict even when its issue set cannot be verified.
  // Use normalized security identifiers independently of market and share class.
  const symbols = new Set(entry.issues.map(issue => issue.symbol))
  const isins = new Set(entry.issues.map(issue => issue.isin))
  return active.some(other => other !== entry && (other.corpCode === entry.corpCode ||
    (Array.isArray(other.issues) && other.issues.some(issue =>
      symbols.has(claimedSymbol(issue?.symbol)) || isins.has(normalizedIsin(issue?.isin))))))
}

// Share evidence from a periodic report older than this is no longer accepted (a newer report is due well before).
const evidenceDays = 465

// Automatic verification: the issue set is complete only when the KRX listed shares add up exactly to the issued shares
// DART reports, class by class. Unlisted or other share classes, or any later issue or cancellation, break the equality.
async function automaticEntry(memberKrx, shares, primary, observation, date) {
  const fail = reason => ({ reason })
  if (!shares || primary.shareClass !== '보통주') return fail('issuer-share-evidence-unavailable')
  const expires = new Date(Date.parse(shares.asOf) + evidenceDays * 86_400_000)
  if (!isDay(shares.asOf) || !(shares.publishedOn <= date) || date > expires.toISOString().slice(0, 10))
    return fail('issuer-validation-expired')
  if (observation.listedShares !== shares.common) return fail('issuer-share-count-mismatch')
  const root = primary.symbol.slice(0, 5)
  const siblings = ((await memberKrx.listIssues?.()) ?? []).filter(issue => issue.symbol !== primary.symbol &&
    issue.market === primary.market && issue.symbol.slice(0, 5) === root && issue.isin?.slice(3, 8) === root)
  if (!memberKrx.listIssues || siblings.some(issue => issue.shareClass === '보통주' || !domesticShareClass.has(issue.shareClass)))
    return fail('issuer-preferred-link-unverified')
  if (siblings.reduce((total, issue) => total + (issue.listedShares ?? NaN), 0) !== shares.preferred)
    return fail('issuer-share-count-mismatch')
  return { entry: { corpCode: shares.corpCode, filing: { receiptId: shares.receiptId, publishedOn: shares.publishedOn },
    evidenceAsOf: shares.asOf, validFrom: shares.publishedOn, validThrough: expires.toISOString().slice(0, 10),
    gdrTreatment: 'no-shares-outside-listed-issues', method: 'dart-share-count-match',
    issues: [observation, ...siblings].map(({ market, symbol, isin, shareClass, listedShares }) =>
      ({ market, symbol, isin, shareClass, listedShares })) } }
}

export function createIssuerMarketReader(memberKrx, registry = [], readShares) {
  return async (symbol, date) => {
    const primary = await memberKrx.cachedIssue(symbol, date)
    const observation = primary ? await memberKrx.cachedMarketObservation(primary, date) : null
    // `reason` keeps registry states apart so an expired claim is not confused with a missing issuer or a mapping failure.
    const unavailable = (reason = 'market-observation-unavailable') => ({
      currency: 'KRW', coverage: { status: 'unverified', reason }, issues: observation ? [observation] : [],
    })
    if (!primary || !observation || !isDay(date)) return unavailable()
    const listing = registry.filter(entry => Array.isArray(entry?.issues) &&
      entry.issues.some(issue => identity(issue) === identity(primary)))
    const active = registry.filter(entry => activeClaim(entry, date))
    let entry
    if (listing.length) {
      // An operator claim always wins, including an expired or incomplete one.
      if (!listing.some(claim => activeClaim(claim, date))) return unavailable('issuer-validation-expired')
      const matches = active.filter(claim => validEvidence(claim) && completeIssueSet(claim) &&
        claim.issues.some(issue => identity(issue) === identity(primary)))
      if (matches.length !== 1) return unavailable('issuer-evidence-incomplete')
      entry = matches[0]
    } else {
      if (!readShares) return unavailable('issuer-not-registered')
      const result = await automaticEntry(memberKrx, await readShares(symbol, date), primary, observation, date)
      if (!result.entry) return unavailable(result.reason)
      if (registry.some(claim => claim?.corpCode === result.entry.corpCode)) return unavailable('issuer-claim-conflict')
      entry = result.entry
    }
    if (hasConflictingClaim(entry, active)) return unavailable('issuer-claim-conflict')
    const observed = await Promise.all(entry.issues.map(async expected => {
      const main = expected.symbol === symbol
      const issue = main ? primary : await memberKrx.cachedIssue(expected.symbol, date)
      if (!issue || identity(issue) !== identity(expected) || !isDay(issue.asOf) || issue.asOf > date) return null
      const trade = main ? observation : await memberKrx.cachedMarketObservation(issue, date)
      if (!trade || identity(trade) !== identity(expected) || trade.tradingDate !== date ||
          trade.listedSharesVerified !== true || trade.listedShares !== expected.listedShares) return null
      return { ...trade, corpCode: entry.corpCode, mappingStatus: 'verified' }
    }))
    if (observed.some(issue => !issue)) return unavailable('listed-shares-changed-or-unverified')
    const { corpCode, filing, evidenceAsOf, validFrom, validThrough, gdrTreatment, method } = entry
    return { currency: 'KRW', coverage: { status: 'verified', corpCode, asOf: date, issues: entry.issues,
      provenance: { filing: { receiptId: filing.receiptId, publishedOn: filing.publishedOn },
        evidenceAsOf, validFrom, validThrough, gdrTreatment, ...(method && { method }) } }, issues: observed }
  }
}
