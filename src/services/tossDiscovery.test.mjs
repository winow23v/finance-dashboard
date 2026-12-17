import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tossIncompleteText, tossRunText } from './tossDiscovery.ts'

test('a partial run on the current day says so, with what is missing', () => {
  assert.equal(tossIncompleteText({ status: 'available', delayed: 1 }), null)
  assert.match(tossIncompleteText({ status: 'stale', delayed: 12, failed: 3 }), /수집 지연 12종목 · 조회 실패 3종목/)
  assert.match(tossIncompleteText({ status: 'stale' }), /완료되지 않은 결과/)
})

test('run state is stated: progress, fallback count, and a previous day is never shown as current', () => {
  const idle = { running: false, done: 0, total: 0, expectedDate: '2026-12-16', sources: { toss: 180, yahoo: 3 } }
  assert.match(tossRunText({ ...idle, running: true, done: 12, total: 200 }, null), /12\/200종목/)
  assert.equal(tossRunText(idle, '2026-12-16'), '일봉 제공처: 토스 180종목 · 조회 실패로 Yahoo 3종목')
  assert.match(tossRunText(idle, '2026-12-15'), /이전 결과/)
})
