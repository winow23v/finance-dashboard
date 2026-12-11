import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addGroup, addMember, createWorkspace, defaultGroupNames, groupStats, groupsOf, limits, moveGroup, moveMember, parseWorkspace, recordAdded,
  removeGroup, removeMember, renameGroup, setNote, transferMember, unassigned, UNASSIGNED, visibleMembers } from './workspaceModel.ts'

const now = '2026-12-10T01:00:00.000Z'
const ids = defaultGroupNames.map((_, index) => 'g' + index)

test('existing watchlist items stay in 미분류 until the user groups them; defaults start empty', () => {
  const workspace = createWorkspace(ids)
  assert.equal(workspace.groups.length, 13)
  assert.ok(workspace.groups.every(group => group.members.length === 0))
  assert.deepEqual(unassigned(workspace, ['KR:005930', 'US:NVDA']), ['KR:005930', 'US:NVDA'])
  const grouped = addMember(workspace, 'g0', 'KR:005930', now)
  assert.deepEqual(unassigned(grouped, ['KR:005930', 'US:NVDA']), ['US:NVDA'])
})

test('a new workspace starts without groups; default names are templates only', () => {
  const workspace = createWorkspace()
  assert.equal(workspace.groups.length, 0)
  assert.deepEqual(unassigned(workspace, ['KR:005930']), ['KR:005930'])
  assert.equal(addGroup(workspace, 'g-new', defaultGroupNames[0], now).groups[0].name, '반도체·AI')
})

test('groups: create, rename, reorder, delete (members fall back to 미분류, never unwatched)', () => {
  let workspace = createWorkspace(ids)
  workspace = addGroup(workspace, 'mine', '  내   관심  ', now)
  assert.equal(workspace.groups.at(-1).name, '내 관심')
  assert.equal(addGroup(workspace, 'x', '   ', now), workspace)
  workspace = renameGroup(workspace, 'g0', '반도체', now)
  assert.equal(workspace.groups[0].name, '반도체')
  workspace = moveGroup(workspace, 'mine', -1, now)
  assert.equal(workspace.groups.at(-2).id, 'mine')
  assert.deepEqual(moveGroup(workspace, 'g0', -1, now).groups.map(group => group.id), workspace.groups.map(group => group.id))
  workspace = addMember(workspace, 'mine', 'KR:000660', now)
  workspace = removeGroup(workspace, 'mine', now)
  assert.deepEqual(unassigned(workspace, ['KR:000660']), ['KR:000660'])
})

test('members: multiple groups, move between groups, reorder, remove from one group only', () => {
  let workspace = createWorkspace(ids)
  workspace = addMember(addMember(workspace, 'g0', 'KR:005930', now), 'g0', 'KR:000660', now)
  workspace = addMember(workspace, 'g12', 'KR:005930', now)
  assert.deepEqual(groupsOf(workspace, 'KR:005930'), ['g0', 'g12'])
  workspace = moveMember(workspace, 'g0', 'KR:000660', -1, now)
  assert.deepEqual(workspace.groups[0].members, ['KR:000660', 'KR:005930'])
  workspace = transferMember(workspace, 'g0', 'g1', 'KR:000660', now)
  assert.deepEqual([workspace.groups[0].members, workspace.groups[1].members], [['KR:005930'], ['KR:000660']])
  workspace = transferMember(workspace, UNASSIGNED, 'g2', 'US:NVDA', now)
  assert.deepEqual(workspace.groups[2].members, ['US:NVDA'])
  workspace = removeMember(workspace, 'g12', 'KR:005930', now)
  assert.deepEqual(groupsOf(workspace, 'KR:005930'), ['g0'])
  assert.deepEqual(visibleMembers(workspace.groups[0], new Set()), [])
  assert.deepEqual(workspace.groups[0].members, ['KR:005930'])
  assert.equal(addMember(workspace, 'g0', 'bad key', now), workspace)
})

test('transferMember: normal move removes the symbol from the source only after the target holds it', () => {
  let workspace = addMember(createWorkspace(ids), 'g0', 'KR:005930', now)
  workspace = transferMember(workspace, 'g0', 'g1', 'KR:005930', now)
  assert.deepEqual([workspace.groups[0].members, workspace.groups[1].members], [[], ['KR:005930']])
  assert.deepEqual(groupsOf(workspace, 'KR:005930'), ['g1'])
})

test('transferMember: a target at the 200-symbol limit refuses the move and the source group is preserved', () => {
  let workspace = addMember(createWorkspace(ids), 'g0', 'KR:005930', now)
  for (let i = 0; i < limits.members; i += 1) workspace = addMember(workspace, 'g1', 'KR:' + String(100000 + i), now)
  assert.equal(workspace.groups[1].members.length, limits.members)
  const before = structuredClone(workspace)
  const after = transferMember(workspace, 'g0', 'g1', 'KR:005930', '2026-12-10T02:00:00.000Z')
  assert.equal(after, workspace)
  assert.deepEqual(after, before)
  assert.deepEqual(after.groups[0].members, ['KR:005930'])
  assert.equal(after.groups[1].members.length, limits.members)
  assert.ok(!after.groups[1].members.includes('KR:005930'))
  // From 미분류 into a full group: nothing changes either.
  assert.equal(transferMember(workspace, UNASSIGNED, 'g1', 'US:NVDA', now), workspace)
})

test('transferMember: a symbol already in the target (even a full one) just leaves the source, without duplicates', () => {
  let workspace = addMember(addMember(createWorkspace(ids), 'g0', 'KR:005930', now), 'g1', 'KR:005930', now)
  workspace = transferMember(workspace, 'g0', 'g1', 'KR:005930', now)
  assert.deepEqual([workspace.groups[0].members, workspace.groups[1].members], [[], ['KR:005930']])
  let full = addMember(createWorkspace(ids), 'g0', 'KR:005930', now)
  for (let i = 0; i < limits.members - 1; i += 1) full = addMember(full, 'g1', 'KR:' + String(100000 + i), now)
  full = addMember(full, 'g1', 'KR:005930', now)
  assert.equal(full.groups[1].members.length, limits.members)
  full = transferMember(full, 'g0', 'g1', 'KR:005930', now)
  assert.deepEqual(full.groups[0].members, [])
  assert.equal(full.groups[1].members.filter(key => key === 'KR:005930').length, 1)
  assert.equal(full.groups[1].members.length, limits.members)
})

test('transferMember: a failed move (missing target group, invalid key) preserves the source group unchanged', () => {
  const workspace = addMember(createWorkspace(ids), 'g0', 'KR:005930', now)
  assert.equal(transferMember(workspace, 'g0', 'no-such-group', 'KR:005930', now), workspace)
  assert.deepEqual(workspace.groups[0].members, ['KR:005930'])
  assert.equal(transferMember(workspace, 'g0', 'g1', 'bad key', now), workspace)
  assert.equal(transferMember(workspace, 'g0', 'g0', 'KR:005930', now), workspace)
})

test('notes are separate from company data, survive unwatching, and an empty note deletes it', () => {
  let workspace = setNote(createWorkspace(ids), 'KR:005930', '메모리 업황 확인', now)
  assert.deepEqual(workspace.notes['KR:005930'], { text: '메모리 업황 확인', updatedAt: now })
  workspace = recordAdded(workspace, ['KR:005930'], now)
  assert.equal(recordAdded(workspace, ['KR:005930'], '2027-01-01T00:00:00Z').addedAt['KR:005930'], now)
  assert.equal(setNote(workspace, 'KR:005930', '  ', now).notes['KR:005930'], undefined)
})

test('parsing drops malformed groups, keys, notes and dates instead of trusting them', () => {
  const parsed = parseWorkspace({ version: 1, updatedAt: 'x', groups: [
    { id: 'ok', name: 'A', collapsed: true, members: ['KR:005930', 'KR:005930', '<script>', 7] },
    { id: 'ok', name: 'dup', members: [] }, { id: 'unassigned', name: 'x', members: [] }, { id: 'bad id!', name: 'x', members: [] }, { id: 'e', name: ' ', members: [] }],
    notes: { 'KR:005930': { text: 'n', updatedAt: now }, 'KR:000660': { text: 'n', updatedAt: 'never' }, bad: { text: 'n', updatedAt: now } },
    addedAt: { 'KR:005930': now, 'US:NVDA': 'x' } })
  assert.deepEqual(parsed, { version: 1, updatedAt: null, groups: [{ id: 'ok', name: 'A', collapsed: true, members: ['KR:005930'] }],
    notes: { 'KR:005930': { text: 'n', updatedAt: now } }, addedAt: { 'KR:005930': now } })
  assert.equal(parseWorkspace({ version: 2, groups: [] }), null)
  assert.equal(parseWorkspace(null), null)
})

test('group statistics use one trading date per market and never mix KR with US', () => {
  const stats = groupStats([
    { key: 'KR:A', market: 'KR', changePercent: 2, turnover: 10, tradingDate: '2026-12-09' },
    { key: 'KR:B', market: 'KR', changePercent: -1, turnover: 50, tradingDate: '2026-12-09' },
    { key: 'KR:C', market: 'KR', changePercent: 5, turnover: 90, tradingDate: '2026-12-08' },
    { key: 'KR:D', market: 'KR', changePercent: null, turnover: null, tradingDate: null },
    { key: 'US:X', market: 'US', changePercent: 1, turnover: null, tradingDate: '2026-12-08' }])
  assert.deepEqual(stats[0], { market: 'KR', tradingDate: '2026-12-09', counted: 2, excluded: 2, up: 1, down: 1, flat: 0,
    averageChangePercent: 0.5, topGainer: 'KR:A', topLoser: 'KR:B', topTurnover: 'KR:B' })
  assert.deepEqual([stats[1].market, stats[1].counted, stats[1].topTurnover], ['US', 1, null])
  assert.deepEqual(groupStats([]), [])
})
