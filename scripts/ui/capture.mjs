// Local preview only: uses the repository's existing, explicitly labelled SAMPLE mode.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright')
import { mkdir, writeFile } from 'node:fs/promises'
const phase = process.argv[2] ?? 'before'
const root = new URL('../../artifacts/ui-v3/', import.meta.url).pathname
await mkdir(root + phase, { recursive: true })
const browser = await chromium.launch({ headless: true })
const pages = process.env.UI_ROUTES?.split(',') ?? ['overview', 'domestic', 'global', 'watchlist', 'stock/KR/XKRX/005930', 'stock/US/XNAS/AAPL', 'economy', 'economy/fx-settings', 'providers', 'settings']
const records = []
for (const theme of ['dark', 'light']) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } })
  await context.addInitScript(theme => {
    localStorage.setItem('finance-sample-admin', '1')
    localStorage.setItem('finance.settings', JSON.stringify({ version: 1, data: { theme, market: 'overview', fontSize: 'normal', units: 'compact', colors: 'red' } }))
  }, theme)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  for (const route of pages) {
    await page.goto('http://127.0.0.1:4173/finance-dashboard/#' + route)
    await page.waitForTimeout(900)
    for (const width of [1920, 1280, 1024, 768, 390, 360]) {
      await page.setViewportSize({ width, height: width < 800 ? 844 : 1080 })
      await page.waitForTimeout(300)
      const name = route.replaceAll('/', '-')
      if ([1920, 390].includes(width)) await page.screenshot({ path: `${root}${phase}/${name}-${theme}-${width}.png`, fullPage: true })
      records.push({ route, theme, width, ...await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth > innerWidth,
        h1: document.querySelector('h1')?.textContent,
        tables: document.querySelectorAll('table').length,
        comments: document.querySelectorAll('.ws-comment').length,
        charts: document.querySelectorAll('.recharts-wrapper, .candle-chart').length,
        offscreen: [...document.querySelectorAll('main *')].filter(el => {
          if (getComputedStyle(el).position === 'fixed' || !el.checkVisibility()) return false
          const rect = el.getBoundingClientRect()
          if (rect.width <= 0 || rect.right <= innerWidth + 2) return false
          for (let parent = el.parentElement; parent; parent = parent.parentElement) {
            if (['auto', 'scroll'].includes(getComputedStyle(parent).overflowX)) return false
          }
          return true
        }).slice(0, 8).map(el => el.tagName + '.' + el.className),
      })) })
    }
  }
  records.push({ theme, errors })
  await context.close()
}
await writeFile(root + phase + '/' + (process.env.UI_MATRIX_NAME ?? 'matrix.json'), JSON.stringify(records, null, 2))
await browser.close()
console.log(JSON.stringify({ phase, cases: records.length - 2, errors: records.filter(r => r.errors?.length), overflow: records.filter(r => r.overflow || r.offscreen?.length) }, null, 2))
