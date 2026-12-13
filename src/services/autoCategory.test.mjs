import assert from 'node:assert/strict'
import { test } from 'node:test'
import { categorize, categoryNames } from './autoCategory.ts'

test('the official code decides the industry; themes are listed beside it and never override it', () => {
  const dell = categorize({ key: 'US:DELL', sicCode: '3571', sector: 'IT 하드웨어', themes: ['반도체·AI', '데이터센터'] })
  assert.deepEqual(dell, { primary: 'IT 하드웨어', basis: 'official', themes: ['AI 서버', '데이터센터', '반도체·AI'] })
  // A member without stored comments gets the same industry and the public themes.
  assert.deepEqual(categorize({ key: 'US:DELL', sicCode: '3571' }), { primary: 'IT 하드웨어', basis: 'official', themes: ['AI 서버', '데이터센터'] })
  assert.equal(categorize({ themes: ['반도체·AI'] }).primary, '분류 확인 중')
  assert.equal(categorize({ sicCode: '3674', sector: '소프트웨어' }).primary, '반도체')
  assert.equal(categorize({ ksicCode: '264', sector: '반도체·전자' }).primary, 'IT 하드웨어')
})

test('the stored label fills only what the code does not name, and no evidence gives no industry', () => {
  assert.equal(categorize({ sicCode: '7389', sector: '결제 네트워크' }).primary, '금융·보험')
  assert.equal(categorize({ sicCode: '7389' }).primary, '기타')
  assert.equal(categorize({ ksicCode: '64992' }).primary, '기타')
  assert.equal(categorize({ sector: '전력 공기업', themes: ['원자력·에너지'] }).primary, '전력·전선')
  assert.equal(categorize({ sector: '조선' }).primary, '기타')
  assert.equal(categorize({}).primary, '분류 확인 중')
  assert.equal(categorize({ segment: 'KOSPI' }).primary, '분류 확인 중')
  assert.equal(categorize({ segment: 'ETF', sector: '반도체' }).primary, 'ETF·ETN')
  assert.equal(categorize({ key: 'US:VOO' }).primary, 'ETF·ETN')
  assert.equal(new Set(categoryNames).size, categoryNames.length)
})
