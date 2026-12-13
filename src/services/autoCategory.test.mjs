import assert from 'node:assert/strict'
import { test } from 'node:test'
import { categorize, categoryNames } from './autoCategory.ts'

test('a name is counted once in its primary category; other evidence becomes tags', () => {
  assert.deepEqual(categorize({ sector: '전력 공기업', themes: ['원자력·에너지', '전력 인프라'] }), { primary: '전력·전선', tags: ['원자력·에너지'] })
  assert.deepEqual(categorize({ sector: 'IT 하드웨어', themes: ['미국 기술주', '반도체·AI'] }), { primary: '반도체', tags: [] })
  assert.equal(categorize({ sector: '보안 소프트웨어', themes: ['사이버보안'] }).primary, '정보보안')
  assert.equal(categorize({ segment: 'ETF', sector: '반도체' }).primary, 'ETF·ETN')
  assert.equal(categorize({ kind: 'etf' }).primary, 'ETF·ETN')
})

test('the official KSIC code is used only where it names a category, and no evidence gives no theme', () => {
  assert.equal(categorize({ ksicCode: '26110' }).primary, '반도체')
  assert.equal(categorize({ ksicCode: '264' }).primary, '기타')
  assert.equal(categorize({ ksicCode: '28302' }).primary, '전력·전선')
  assert.equal(categorize({ ksicCode: '64992' }).primary, '기타')
  assert.equal(categorize({ sector: '조선', themes: ['조선·해양'] }).primary, '기타')
  assert.equal(categorize({}).primary, '분류 확인 중')
  assert.equal(categorize({ segment: 'KOSPI' }).primary, '분류 확인 중')
  assert.equal(new Set(categoryNames).size, categoryNames.length)
})
