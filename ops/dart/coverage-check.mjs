// Read-only: would issuer coverage be verified automatically (no registry) for a symbol, from the server's own caches?
// It imports the deployed API modules, reads cached KRX and DART files, calls no provider and writes nothing.
//   node coverage-check.mjs <api-dir> <krx-member-cache-dir> <dart-financial-cache-dir> <symbol> [registry.json]
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [api, krxRoot, dartRoot, symbol, registryFile] = process.argv.slice(2)
if (!symbol || !/^[0-9A-Z]{6}$/.test(symbol)) {
  console.error('Usage: node coverage-check.mjs <api-dir> <krx-cache> <dart-cache> <symbol> [registry.json]')
  process.exit(2)
}
const load = name => import(pathToFileURL(join(resolve(api), name)).href)
const { createKrxProvider } = await load('krx-provider.mjs')
const { createIssuerMarketReader } = await load('issuer-market-coverage-provider.mjs')
const krx = createKrxProvider({ root: resolve(krxRoot), key: '', scheduledOnly: true, log: () => {} })

const issue = await krx.cachedIssue(symbol)
const date = (issue && await krx.cachedMarketObservation(issue))?.tradingDate
if (!date) { console.log('KRX observation unavailable for', symbol); process.exit(1) }
// The server's own cached read, with its issue-identity, corp-code and filing-date checks.
const { createDartFinancialCollector } = await load('dart-financials-provider.mjs')
const collector = createDartFinancialCollector({ root: resolve(dartRoot), clock: Date.now,
  issueFor: (code, day) => krx.cachedIssue(code, day) })
const financials = await collector.readCached(symbol, date)
const shares = financials.shareholder?.shares ?? null
console.log('DART shares', shares ? JSON.stringify(shares) : 'unavailable (' + (financials.shareholder?.sharesStatus === 'collected' ? 'filed after the trading date'
  : financials.shareholder?.sharesStatus ?? financials.mapping?.reason ?? 'not-collected') + ')')
const result = await createIssuerMarketReader(krx, [], async () => shares)(symbol, date)
console.log('trading date', date)
console.log('automatic verification', result.coverage.status, result.coverage.reason ?? '')
for (const row of result.issues) console.log('KRX listed', row.symbol, row.shareClass, row.listedShares)

// Compare with the operator claim, expired or not.
const claim = registryFile && JSON.parse(await readFile(registryFile, 'utf8')).issuers
  .find(entry => entry.issues?.some(item => item.symbol === symbol))
if (claim) {
  const listed = new Map(result.issues.map(row => [row.symbol, row.listedShares]))
  for (const item of claim.issues) console.log('registry', item.symbol, item.listedShares,
    listed.get(item.symbol) === item.listedShares ? 'same' : 'DIFFERENT (' + (listed.get(item.symbol) ?? 'not in result') + ')')
  console.log('registry receipt', claim.filing.receiptId, claim.filing.receiptId === shares?.receiptId ? 'same as DART' : 'differs from DART')
}
