import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// A source check, since these tests run without a DOM. The chart effect depends on its array props and sets state after
// building, so a default written inline in the signature ([], {}, a function) rebuilds the chart on every render.
const source = readFileSync(new URL('./PriceChart.tsx', import.meta.url), 'utf8')

test('PriceChart defaults keep one identity between renders', () => {
  const signature = source.match(/export function PriceChart\(\{([^}]*)\}/)?.[1]
  assert.ok(signature)
  assert.doesNotMatch(signature, /=\s*(\[|\{|\(|new\s|function)/)
  for (const [prop, constant] of [['bars', 'EMPTY_BARS'], ['lines', 'EMPTY_LINES']]) {
    assert.match(signature, new RegExp(`\\b${prop} = ${constant}\\b`))
    assert.match(source, new RegExp(`^const ${constant}\\b`, 'm'))
  }
})
