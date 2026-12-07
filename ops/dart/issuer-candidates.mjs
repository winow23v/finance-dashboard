#!/usr/bin/env node
// Builds a CANDIDATE issuer list from KRX listings and OPEN DART corpCode.xml.
// It never writes issuer-coverage.json. The output uses schemaVersion "candidate-1", which the API registry loader rejects,
// so a candidate cannot be activated without an operator promoting verified entries by hand.
import { readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'

const isinOf = isin => typeof isin === 'string' ? isin.trim().toUpperCase() : ''
const normalizeName = name => String(name ?? '').replace(/\s+/g, '').replace(/\(주\)|㈜|주식회사/g, '')
const preferredSuffix = /우[A-Z]?$|우\(전환\)$|[0-9]우[A-Z]?$|우선주$/

export function parseCorpCodeXml(xml) {
  const companies = []
  for (const block of String(xml).split('<list>').slice(1)) {
    const field = tag => block.match(new RegExp('<' + tag + '>([^<]*)</' + tag + '>'))?.[1]?.trim() ?? ''
    const id = field('corp_code'), ticker = field('stock_code')
    if (/^\d{8}$/.test(id) && /^[0-9A-Z]{6}$/.test(ticker)) companies.push({ id, name: field('corp_name'), ticker })
  }
  return companies
}

export function buildIssuerCandidates({ krxIssues, dartCompanies, generatedAt }) {
  const conflicts = [], unmapped = [], manualOnly = []
  const byTicker = new Map()
  for (const company of dartCompanies) {
    if (!byTicker.has(company.ticker)) byTicker.set(company.ticker, [])
    byTicker.get(company.ticker).push(company)
  }
  const seenSymbols = new Set(), seenIsins = new Set()
  const valid = []
  for (const raw of krxIssues) {
    const issue = { market: raw.market, symbol: raw.symbol, isin: isinOf(raw.isin), shareClass: raw.shareClass,
      listedShares: raw.listedShares, name: raw.name ?? null }
    const problems = []
    if (!['KOSPI', 'KOSDAQ'].includes(issue.market)) problems.push('market')
    if (!/^[0-9A-Z]{6}$/.test(issue.symbol ?? '')) problems.push('symbol')
    if (!/^KR[A-Z0-9]{10}$/.test(issue.isin)) problems.push('isin-format')
    else if (/^KR7/.test(issue.isin) && issue.isin.slice(3, 9) !== issue.symbol) problems.push('isin-symbol-mismatch')
    if (!Number.isSafeInteger(issue.listedShares) || issue.listedShares <= 0) problems.push('listed-shares')
    if (seenSymbols.has(issue.symbol) || seenIsins.has(issue.isin)) problems.push('duplicate-identifier')
    seenSymbols.add(issue.symbol); seenIsins.add(issue.isin)
    if (problems.length) conflicts.push({ symbol: raw.symbol, isin: issue.isin, reason: problems }); else valid.push(issue)
  }
  const issuers = new Map()
  const commons = valid.filter(issue => issue.shareClass === '보통주')
  for (const issue of commons) {
    const matches = byTicker.get(issue.symbol) ?? []
    const ids = new Set(matches.map(company => company.id))
    if (ids.size === 0) { unmapped.push({ symbol: issue.symbol, reason: 'no-exact-dart-stock-code' }); continue }
    if (ids.size > 1) { conflicts.push({ symbol: issue.symbol, reason: ['ambiguous-corp-code'] }); continue }
    const corpCode = matches[0].id
    if (!issuers.has(corpCode)) issuers.set(corpCode, { corpCode, name: matches[0].name, issues: [], preferredCandidates: [] })
    issuers.get(corpCode).issues.push(issue)
  }
  const byName = new Map([...issuers.values()].map(entry => [normalizeName(entry.name), entry]))
  for (const issue of valid.filter(item => item.shareClass !== '보통주')) {
    // DART lists the common stock code only, so this link is a name heuristic that a human must confirm.
    const base = normalizeName(issue.name).replace(preferredSuffix, '')
    const owner = issue.name && preferredSuffix.test(normalizeName(issue.name)) ? byName.get(base) : null
    if (owner) owner.preferredCandidates.push(issue)
    else manualOnly.push({ symbol: issue.symbol, isin: issue.isin, shareClass: issue.shareClass, reason: 'issuer-link-unavailable' })
  }
  const base = ['filing.receiptId/publishedOn (사업보고서 접수번호와 공시일)', 'gdrTreatment (included-in-domestic-shares | none-issued)',
    'listedShares를 공시와 대조', 'evidenceAsOf, validFrom, validThrough 기간']
  return {
    schemaVersion: 'candidate-1', generatedAt,
    notice: 'CANDIDATE ONLY. Not loadable as issuer-coverage.json. Each issuer needs the manual items before promotion.',
    issuers: [...issuers.values()].map(entry => ({ ...entry,
      autoChecks: { dartExactStockCode: true, krxIsinMatchesSymbol: true, commonIssueCount: entry.issues.length },
      needsManual: entry.preferredCandidates.length ? ['preferred-link-by-name 확인', ...base] : base })),
    unmapped, conflicts, manualOnly,
    totals: { krxIssues: krxIssues.length, valid: valid.length, issuers: issuers.size, unmapped: unmapped.length,
      conflicts: conflicts.length, manualOnly: manualOnly.length },
  }
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).reduce((out, value, index, all) =>
    value.startsWith('--') ? [...out, [value.slice(2), all[index + 1]]] : out, []))
  if (!args.krx || !(args['dart-zip'] || args['dart-xml']) || !args.out) {
    console.error('usage: issuer-candidates.mjs --krx krx-issues.json (--dart-zip CORPCODE.zip | --dart-xml CORPCODE.xml) --out candidates.json')
    process.exit(2)
  }
  const xml = args['dart-xml'] ? await readFile(args['dart-xml'], 'utf8') : execFileSync('unzip', ['-p', args['dart-zip']], { maxBuffer: 256 * 1024 * 1024 }).toString('utf8')
  const result = buildIssuerCandidates({ krxIssues: JSON.parse(await readFile(args.krx, 'utf8')), dartCompanies: parseCorpCodeXml(xml),
    generatedAt: new Date().toISOString() })
  await writeFile(args.out, JSON.stringify(result, null, 2), { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify(result.totals))
}
if (import.meta.url === 'file://' + process.argv[1]) await main()
