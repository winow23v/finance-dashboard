import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright')
const root = new URL('../../artifacts/ui-v3/', import.meta.url).pathname
const browser = await chromium.launch({ headless: true })
const touchOnly = process.argv.includes('--touch')
const results = []
for (const phase of touchOnly ? [] : ['before', 'after']) {
  for (const theme of ['dark', 'light']) {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } })
    await context.addInitScript(theme => {
      localStorage.setItem('finance.settings', JSON.stringify({ version: 1, data: { theme } }))
    }, theme)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
    await page.goto(`http://127.0.0.1:${phase === 'before' ? 4174 : 4175}/finance-dashboard/`)
    await page.getByRole('heading', { name: '회원 전용 대시보드', exact: true }).waitFor()
    for (const width of [1920, 1280, 1024, 768, 390, 360]) {
      await page.setViewportSize({ width, height: width < 800 ? 844 : 1080 })
      await page.waitForTimeout(150)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
      assert(!overflow, `Login ${phase}/${theme}/${width}`)
      results.push({ phase, theme, width, screen: 'login', overflow, errors: [...errors] })
      if ([1920, 390].includes(width)) await page.screenshot({ path: `${root}${phase}/login-${theme}-${width}.png`, fullPage: true })
    }
    await context.close()
  }
}
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
await context.addInitScript(() => localStorage.setItem('finance-sample-admin', '1'))
const page = await context.newPage()
await page.goto('http://127.0.0.1:4173/finance-dashboard/#overview')
await page.waitForTimeout(600)
const luminance = hex => {
  const value = hex.replace('#', '')
  const n = value.length === 3 ? [...value].map(c => c + c).join('') : value
  const rgb = n.match(/../g).map(v => parseInt(v, 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
  return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2]
}
const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05)
const contrasts = []
for (const theme of touchOnly ? [] : ['dark', 'light']) {
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
  const tokens = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement)
    return Object.fromEntries(['background', 'panel', 'control', 'text', 'muted', 'accent', 'accent-bg', 'red', 'blue', 'green', 'favorite'].map(key => [key, style.getPropertyValue('--' + key).trim()]))
  })
  for (const ink of ['text', 'muted', 'accent', 'red', 'blue', 'green', 'favorite']) {
    for (const surface of ['background', 'panel', 'control']) {
      const ratio = contrast(tokens[ink], tokens[surface])
      contrasts.push({ theme, ink, surface, ratio: +ratio.toFixed(2), pass: ratio >= 4.5 })
    }
  }
  const ratio = contrast(tokens.accent, tokens['accent-bg'])
  contrasts.push({ theme, ink: 'accent', surface: 'accent-bg', ratio: +ratio.toFixed(2), pass: ratio >= 4.5 })
  await page.getByRole('button', { name: '통합 검색', exact: true }).click()
  const search = page.getByRole('combobox')
  await search.fill('삼성')
  const focus = await search.evaluate(el => ({ focused: el === document.activeElement, outline: getComputedStyle(el).outlineStyle }))
  assert(focus.focused)
  await page.screenshot({ path: `${root}after/search-${theme}-1280.png` })
  await page.keyboard.press('Escape')
}
// Touch targets at Steam Deck width, and large-text mobile layout.
const touch = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: false })
await touch.addInitScript(() => {
  localStorage.setItem('finance-sample-admin', '1')
  localStorage.setItem('finance.settings', JSON.stringify({ version: 1, data: { theme: 'dark', fontSize: 'large' } }))
})
const touchPage = await touch.newPage()
await touchPage.goto('http://127.0.0.1:4173/finance-dashboard/#watchlist')
await touchPage.waitForTimeout(600)
const targets = await touchPage.locator('.ws-row-actions button').evaluateAll(elements => elements.map(el => ({ label: el.getAttribute('aria-label'), width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height })))
assert(targets.length > 0 && targets.every(target => target.width >= 44 && target.height >= 44))
await touchPage.setViewportSize({ width: 360, height: 800 })
assert(await touchPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
await writeFile(root + 'touch-large-text.json', JSON.stringify({ targets, mobileLargeTextOverflow: false }, null, 2))
await touch.close()
if (!touchOnly) {
  await writeFile(root + 'login-matrix.json', JSON.stringify(results, null, 2))
  await writeFile(root + 'contrast.json', JSON.stringify(contrasts, null, 2))
}
await context.close()
await browser.close()
console.log(JSON.stringify({ loginCases: results.length, touchTargets: targets.length, contrastPairs: contrasts.length, contrastFailures: contrasts.filter(r => !r.pass), errors: results.filter(r => r.errors.length) }, null, 2))
assert(contrasts.every(r => r.pass), 'Token contrast below 4.5:1')
