import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

// The API release is a tar of exactly the files below (.github/workflows/oracle-vps.yml), and the installed receiver
// refuses any other file name. A module outside both lists is missing in production although every test passes here.
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const allowed = /^(server\.mjs|market-cache\.mjs|krx-backfill\.mjs|[^/]+-provider\.mjs|[^/]+\.test\.mjs|package\.json|package-lock\.json)$/
const packaged = () => execFileSync('git', ['ls-files', '--', 'vps-api'], { cwd: root, encoding: 'utf8' }).split('\n')
  .filter(file => file.startsWith('vps-api/') && !file.slice(8).includes('/')).map(file => file.slice(8))
  .filter(file => allowed.test(file) && file !== 'sec-provider.mjs')

test('every module the server loads at start is in the release package and passes the receiver file-name rule', () => {
  const files = new Set(packaged())
  const seen = new Set(['server.mjs'])
  for (const file of seen) {
    assert.ok(files.has(file), `${file} is imported at runtime but is not in the release package`)
    const source = readFileSync(join(root, 'vps-api', file), 'utf8')
    for (const [, target] of source.matchAll(/(?:from|import)\s*\(?\s*['"]\.\/([^'"]+\.mjs)['"]/g)) {
      if (target === 'sec-provider.mjs') continue // deliberately not deployed: loaded on demand, absent means disabled
      assert.ok(allowed.test(target), `${file} imports ${target}, which the receiver refuses`)
      seen.add(target)
    }
  }
  assert.ok(seen.has('challenge-provider.mjs') && seen.has('challenge-schedule-provider.mjs'))
})

test('the package built the way the workflow builds it starts the app from a clean directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-'))
  try {
    const list = packaged()
    execFileSync('tar', ['-cf', join(dir, 'r.tar'), ...list.map(file => 'vps-api/' + file), '--transform=s|^vps-api/||'], { cwd: root })
    execFileSync('tar', ['-xf', 'r.tar'], { cwd: dir })
    if (existsSync(join(root, 'vps-api/node_modules'))) symlinkSync(join(root, 'vps-api/node_modules'), join(dir, 'node_modules'))
    assert.ok(list.includes('challenge-schedule-provider.mjs'))
    const out = execFileSync(process.execPath, ['--input-type=module', '-e',
      `const m = await import(${JSON.stringify(pathToFileURL(join(dir, 'server.mjs')).href)}); console.log(typeof m.buildApp)`], { cwd: dir, encoding: 'utf8' })
    assert.equal(out.trim(), 'function')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
