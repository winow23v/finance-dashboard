#!/usr/bin/env node
// Builds a CANDIDATE issuer list from KRX listings and OPEN DART corpCode.xml.
// It never writes issuer-coverage.json. The output uses schemaVersion "candidate-1", which the API registry loader rejects,
// so a candidate cannot be activated without an operator promoting verified entries by hand.
import { readFile, writeFile } from 'node:fs/promises'
import { buildIssuerCandidates, parseCorpCodeXml } from '../../vps-api/issuer-candidates-provider.mjs'
export { buildIssuerCandidates, parseCorpCodeXml }
import { execFileSync } from 'node:child_process'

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
