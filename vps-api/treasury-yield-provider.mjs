// US Treasury daily par yield curve (official daily publication, no key). One CSV per calendar year, newest day first.
import { isDay, ProviderError } from './public-provider.mjs'

const tenors = [['2Y', '2 Yr'], ['10Y', '10 Yr'], ['30Y', '30 Yr']]
const url = year => `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`
const invalid = () => new ProviderError(502, 'INVALID_PROVIDER_RESPONSE')

export function parseYieldCsv(text) {
  const lines = text.trim().split(/\r?\n/).map(line => line.split(',').map(cell => cell.replace(/^"|"$/g, '').trim()))
  const header = lines[0]
  const columns = tenors.map(([, name]) => header.indexOf(name))
  if (header[0] !== 'Date' || columns.includes(-1)) throw invalid()
  return lines.slice(1).map(cells => {
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(cells[0])
    const date = match && `${match[3]}-${match[1]}-${match[2]}`
    if (!date || !isDay(date) || cells.length !== header.length) throw invalid()
    return { date, values: columns.map(index => {
      if (cells[index] === '' || cells[index] === 'N/A') return null
      const value = Number(cells[index])
      if (!Number.isFinite(value) || value < -5 || value > 30) throw invalid()
      return value
    }) }
  }).sort((a, b) => b.date.localeCompare(a.date))
}

/** Each tenor against its own previous published business day. The change is a difference in basis points, not a ratio. */
export function summarizeYields(days) {
  return tenors.map(([id], index) => {
    const published = days.filter(day => day.values[index] !== null)
    const [latest, previous] = published
    return { id, value: latest ? latest.values[index] : null, date: latest?.date ?? null,
      previousDate: previous?.date ?? null,
      changeBp: latest && previous ? Math.round((latest.values[index] - previous.values[index]) * 100) : null }
  })
}

export function createTreasuryYieldProvider({ fetchImpl = fetch, clock = Date.now, ttlMs = 3_600_000, retryMs = 15 * 60_000, timeoutMs = 8000 } = {}) {
  let cached = null, pending = null, nextAt = 0, failed = false
  async function read(year) {
    try {
      const response = await fetchImpl(url(year), { headers: { Accept: 'text/csv' }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
      if (!response.ok) { void response.body?.cancel().catch(() => {}); throw new ProviderError(502, 'PROVIDER_UNAVAILABLE') }
      const text = await response.text()
      if (text.length > 512 * 1024) throw invalid()
      return parseYieldCsv(text)
    } catch (error) {
      if (error instanceof ProviderError) throw error
      throw new ProviderError(502, 'PROVIDER_UNAVAILABLE')
    }
  }
  async function load() {
    const year = new Date(clock()).getUTCFullYear()
    // A failed read of this year's file is a failed refresh. Last year's file only completes one that was read: in the
    // first days of January the previous business day is in it.
    let days = await read(year)
    if (days.length < 2) days = [...days, ...await read(year - 1)]
    const rows = summarizeYields(days)
    if (rows.every(row => row.value === null)) throw invalid()
    return { rows, collectedAt: new Date(clock()).toISOString() }
  }
  return async function treasuryYields() {
    if (!pending && clock() >= nextAt) {
      pending = load().then(data => { cached = data; failed = false; nextAt = clock() + ttlMs },
        error => { failed = true; nextAt = clock() + retryMs; if (!cached) throw error }).finally(() => { pending = null })
      pending.catch(() => {})
    }
    if (!cached) {
      if (pending) await pending
      if (!cached) throw new ProviderError(503, 'PROVIDER_UNAVAILABLE')
    }
    return { source: { name: 'U.S. Department of the Treasury', url: 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates' },
      ...cached, ...(failed && { refreshFailed: true }) }
  }
}
