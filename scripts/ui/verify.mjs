// Run against local, explicitly labelled SAMPLE previews; never signs in or contacts production.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright')
const root = new URL('../../artifacts/ui-v3/', import.meta.url).pathname
await mkdir(root + 'interactions', { recursive: true })
const browser = await chromium.launch({ headless: true })
const results = []
const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } })
await context.addInitScript(() => {
  localStorage.setItem('finance-sample-admin', '1')
  localStorage.setItem('finance.settings', JSON.stringify({ version: 1, data: { theme: 'dark', market: 'overview', fontSize: 'normal', units: 'compact', colors: 'red' } }))
  if (!localStorage.getItem('finance.workspace.sample-user')) localStorage.setItem('finance.workspace.sample-user', JSON.stringify({ version: 1, data: {
    version: 1, updatedAt: null, addedAt: {}, notes: {}, groups: [
      { id: 'g-semi', name: '반도체·AI', collapsed: false, members: ['KR:005930', 'KR:000660', 'US:NVDA'] },
      { id: 'g-platform', name: '플랫폼·에너지', collapsed: false, members: ['KR:035420', 'KR:373220', 'US:AAPL'] },
    ],
  } }))
})
const page = await context.newPage()
page.setDefaultTimeout(8000)
const errors = []
page.on('pageerror', error => errors.push(error.message))
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
const visit = async hash => {
  await page.goto('http://127.0.0.1:4173/finance-dashboard/#' + hash)
  await page.waitForTimeout(750)
}
const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('finance.workspace.sample-user')).data)
const record = name => results.push({ name, status: 'PASS' })
try {
  await visit('watchlist')
  assert.equal(await page.locator('.ws-comment p').count(), 5)
  for (const comment of await page.locator('.ws-comment p').all()) assert(await comment.isVisible())
  await page.getByRole('searchbox', { name: '검색', exact: true }).fill('반도체')
  assert.equal(await page.locator('.ws-name').count(), 1)
  await page.getByRole('searchbox', { name: '검색', exact: true }).fill('')
  assert.equal(await page.locator('.ws-name').count(), 6)
  record('사업 설명·AI 코멘트 기본 표시 및 종목 필터')

  await page.getByRole('button', { name: '그룹 추가', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '그룹 추가', exact: true })
  await dialog.getByRole('textbox', { name: '그룹 이름', exact: true }).fill('검증 그룹')
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  assert((await saved()).groups.some(group => group.name === '검증 그룹'))
  await page.getByRole('button', { name: /검증 그룹 0/ }).click()
  await page.getByRole('button', { name: '검증 그룹 이름 변경', exact: true }).click()
  await page.getByRole('dialog').getByRole('textbox').fill('검증 그룹 수정')
  await page.keyboard.press('Escape')
  assert(!(await saved()).groups.some(group => group.name === '검증 그룹 수정'))
  await page.getByRole('button', { name: '검증 그룹 이름 변경', exact: true }).click()
  await page.getByRole('dialog').getByRole('textbox').fill('검증 그룹 수정')
  await page.getByRole('dialog').getByRole('button', { name: '저장', exact: true }).click()
  assert((await saved()).groups.some(group => group.name === '검증 그룹 수정'))
  record('그룹 생성·이름 변경·Escape 취소·브라우저 저장')

  await page.getByRole('button', { name: '전체 6', exact: true }).click()
  await page.getByRole('button', { name: 'SAMPLE 전자 상세·메모', exact: true }).click()
  await page.getByRole('textbox', { name: 'SAMPLE 전자 개인 메모', exact: true }).fill('로컬 UI 검증 메모')
  await page.locator('.ws-note-actions').getByRole('button', { name: '저장', exact: true }).click()
  assert.equal((await saved()).notes['KR:005930'].text, '로컬 UI 검증 메모')
  await page.locator('.ws-detail').getByRole('checkbox', { name: '플랫폼·에너지', exact: true }).check()
  assert.equal((await saved()).groups.filter(group => group.members.includes('KR:005930')).length, 2)
  await page.locator('.ws-detail').first().getByLabel('이 그룹에서 이동').selectOption('g-platform')
  const moved = await saved()
  assert(!moved.groups.find(group => group.id === 'g-semi').members.includes('KR:005930'))
  assert(moved.groups.find(group => group.id === 'g-platform').members.includes('KR:005930'))
  await page.reload()
  await page.waitForTimeout(600)
  assert.equal((await saved()).notes['KR:005930'].text, '로컬 UI 검증 메모')
  record('메모 저장·새로고침 유지·복수 그룹·그룹 이동')

  await page.locator('.ws-overview > summary').click()
  assert(await page.locator('.ws-overview table').isVisible())
  assert((await page.locator('.ws-overview').innerText()).includes('동일 기준일 확인'))
  await page.locator('.ws-overview > summary').click()
  await page.getByRole('button', { name: '접기: 반도체·AI', exact: true }).click()
  assert.equal(await page.getByRole('button', { name: '펼치기: 반도체·AI', exact: true }).getAttribute('aria-expanded'), 'false')
  await page.getByRole('button', { name: '펼치기: 반도체·AI', exact: true }).click()
  record('그룹 요약·기준일별 거래대금·접기·펼치기')

  const search = page.getByRole('button', { name: '통합 검색', exact: true })
  await search.focus()
  await page.keyboard.press('Control+k')
  assert.equal(await page.locator('.command-dialog').evaluate(el => getComputedStyle(el).animationName), 'none')
  assert(await page.locator('.command-dialog').getByRole('combobox').evaluate(el => el === document.activeElement))
  await page.keyboard.press('Escape')
  assert(await search.evaluate(el => el === document.activeElement))
  await page.keyboard.press('Control+k')
  await page.locator('.command-dialog').getByRole('combobox').fill('경제지표')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  assert(page.url().endsWith('#economy'))
  record('Ctrl+K 검색·즉시 표시·포커스 복귀·키보드 탐색')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.mobile-navigation').getByRole('button', { name: '전체', exact: true }).click()
  const menu = page.getByRole('dialog', { name: '전체 메뉴', exact: true })
  assert(await menu.isVisible())
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab')
    // Native dialogs may hand Tab to browser chrome (activeElement becomes body), never to background controls.
    assert(await menu.evaluate(el => el.contains(document.activeElement) || document.activeElement === document.body))
  }
  assert(await menu.getByRole('navigation', { name: '모바일 관리자 메뉴', exact: true }).isVisible())
  await menu.getByRole('link', { name: '설정', exact: true }).click()
  assert(!(await menu.isVisible()))
  assert(page.url().endsWith('#settings'))
  record('모바일 Drawer·키보드 포커스 제한·관리자 분리·메뉴 이동')

  await page.setViewportSize({ width: 1280, height: 900 })
  await visit('stock/KR/XKRX/005930')
  const chart = page.locator('.stock-history').first()
  await chart.getByRole('button', { name: '120일', exact: true }).click()
  await chart.getByRole('button', { name: '캔들', exact: true }).click()
  await page.getByRole('button', { name: '데이터 새로고침', exact: true }).click()
  await page.waitForTimeout(800)
  assert.equal(await chart.getByRole('button', { name: '120일', exact: true }).getAttribute('aria-pressed'), 'true')
  assert.equal(await chart.getByRole('button', { name: '캔들', exact: true }).getAttribute('aria-pressed'), 'true')
  record('종목 차트 갱신 후 기간·캔들 선택 보존')

  await page.getByRole('tab', { name: '기업 분석 8항목', exact: true }).click()
  await page.waitForTimeout(600)
  assert.equal(await page.locator('.analysis-questions > li').count(), 8)
  assert(await page.locator('.segment-bars').isVisible())
  await page.getByRole('tab', { name: '분기', exact: true }).first().click()
  assert.equal(await page.getByRole('tab', { name: '분기', exact: true }).first().getAttribute('aria-selected'), 'true')
  await page.getByRole('tab', { name: 'TTM', exact: true }).first().click()
  assert.equal(await page.getByRole('tab', { name: 'TTM', exact: true }).first().getAttribute('aria-selected'), 'true')
  record('기업 분석 8항목·매출 시각화·연간/분기/TTM 탭')

  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
    for (const width of [1920, 1280, 1024, 768, 390, 360]) {
      await page.setViewportSize({ width, height: width < 800 ? 844 : 1080 })
      await page.waitForTimeout(400)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
      assert(!overflow, `Analysis overflow at ${theme}/${width}`)
      if ([1920, 390].includes(width)) await page.screenshot({ path: `${root}interactions/analysis-${theme}-${width}.png`, fullPage: true })
    }
  }
  record('기업 분석 펼친 상태 6개 해상도·두 테마')

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await visit('watchlist')
  await page.getByRole('button', { name: '그룹 추가', exact: true }).click()
  const duration = await page.getByRole('dialog').evaluate(el => parseFloat(getComputedStyle(el).animationDuration))
  assert(duration <= 0.001)
  await page.keyboard.press('Escape')
  record('prefers-reduced-motion 모달')
  assert.deepEqual(errors, [])
  record('상호작용 중 console.error 및 런타임 오류 없음')
} catch (error) {
  results.push({ name: 'Interaction verification', status: 'FAIL', error: String(error) })
  await page.screenshot({ path: root + 'interactions/failure.png', fullPage: true })
  process.exitCode = 1
} finally {
  await writeFile(root + 'interactions/results.json', JSON.stringify({ results, errors }, null, 2))
  await context.close()
  await browser.close()
  console.log(JSON.stringify(results, null, 2))
}
