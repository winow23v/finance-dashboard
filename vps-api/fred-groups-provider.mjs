// Further US series for the economy screen, read one category at a time when a member opens it. Same terms as the default
// set in fred-provider.mjs: nothing is kept beyond the short cache and a failed refresh is not answered with older values.
import { FredError } from './fred-provider.mjs'
import { isDay } from './public-provider.mjs'

const percent = { units: /^Percent/, unit: '%' }
const yoy = { units: /^Index/, transform: 'pc1', unit: '%' }
export const fredGroups = {
  rates: [
    { id: 'DGS30', name: '미국 30년물 국채금리', frequency: 'D', ...percent },
    { id: 'T10Y2Y', name: '장단기 금리차 (10년−2년)', frequency: 'D', ...percent, unit: '%p' },
  ],
  prices: [
    { id: 'CPILFESL', name: '근원 CPI (전년 동월 대비)', frequency: 'M', ...yoy },
    { id: 'PPIFIS', name: 'PPI 최종수요 (전년 동월 대비)', frequency: 'M', ...yoy },
    { id: 'PCEPI', name: 'PCE 물가 (전년 동월 대비)', frequency: 'M', ...yoy },
    { id: 'PCEPILFE', name: '근원 PCE 물가 (전년 동월 대비)', frequency: 'M', ...yoy },
  ],
  growth: [
    { id: 'A191RL1Q225SBEA', name: '실질 GDP 성장률 (전기 대비 연율)', frequency: 'Q', ...percent },
    { id: 'RSAFS', name: '소매판매 (전년 동월 대비)', frequency: 'M', units: /Dollars/, transform: 'pc1', unit: '%' },
    { id: 'PAYEMS', name: '비농업 고용 증감', frequency: 'M', units: /^Thousands of Persons/, transform: 'chg', unit: '천 명' },
    { id: 'JTSJOL', name: 'JOLTS 구인 건수', frequency: 'M', units: /Thousands/, unit: '천 건' },
  ],
  liquidity: [
    { id: 'WALCL', name: '연준 총자산', frequency: 'W', units: /Dollars/, dollars: true },
    { id: 'WTREGEN', name: '재무부 일반계정 (TGA)', frequency: 'W', units: /Dollars/, dollars: true },
    { id: 'RRPONTSYD', name: '역레포 (RRP)', frequency: 'D', units: /Dollars/, dollars: true },
    { id: 'M2SL', name: 'M2 통화량', frequency: 'M', units: /Dollars/, dollars: true },
    { id: 'NFCI', name: '금융환경지수 (시카고 연은, 0보다 높으면 긴축적)', frequency: 'W', units: /Index/, unit: '' },
  ],
}

// Dollar series are shown in billions whichever scale FRED publishes them in; an unknown scale is refused, not guessed.
function billions(units) {
  if (/^Millions of/.test(units)) return 1e-3
  if (/^Billions of/.test(units)) return 1
  if (/^Trillions of/.test(units)) return 1e3
  throw new FredError(502)
}

async function readJson(response) {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    if ([401, 403, 423].includes(response.status)) throw new FredError(502, 'FRED_ACCESS_DENIED')
    if (response.status === 429) throw new FredError(503, 'FRED_RATE_LIMITED')
    throw new FredError(502)
  }
  const text = await response.text()
  if (text.length > 64 * 1024) throw new FredError(502)
  return JSON.parse(text)
}

export function normalizeSeries(definition, metadata, observations) {
  const info = metadata?.seriess?.[0]
  const rows = observations?.observations
  if (info?.id !== definition.id || info.frequency_short !== definition.frequency || typeof info.units !== 'string'
    || !definition.units.test(info.units) || !Array.isArray(rows) || rows.length > 14) throw new FredError(502)
  const scale = definition.dollars ? billions(info.units) : 1
  const valid = []
  for (const { date, value } of rows) {
    if (!isDay(date) || typeof value !== 'string') throw new FredError(502)
    if (value === '.') continue
    if (!/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)) throw new FredError(502)
    valid.push({ date, value: Number(value) * scale })
  }
  valid.sort((a, b) => b.date.localeCompare(a.date))
  const [latest, previous] = valid
  return { seriesId: definition.id, name: definition.name, unit: definition.dollars ? '십억 달러' : definition.unit,
    value: latest ? latest.value : null, observationDate: latest?.date ?? null,
    change: latest && previous ? latest.value - previous.value : null, previousObservationDate: previous?.date ?? null,
    url: `https://fred.stlouisfed.org/series/${definition.id}` }
}

export function createFredGroupsProvider({
  fetchImpl = fetch, clock = Date.now, apiKey = () => process.env.FRED_API_KEY?.trim(), timeoutMs = 9000, cacheMs = 5 * 60_000, retryMs = 60_000,
} = {}) {
  const state = new Map(Object.keys(fredGroups).map(group => [group, {}]))
  async function load(group, key) {
    const signal = AbortSignal.timeout(timeoutMs)
    const request = async (path, params) => {
      const url = new URL(path, 'https://api.stlouisfed.org')
      url.search = new URLSearchParams({ ...params, api_key: key, file_type: 'json' })
      return readJson(await fetchImpl(url, { signal, redirect: 'error', cache: 'no-store' }))
    }
    const settled = await Promise.allSettled(fredGroups[group].map(async definition => normalizeSeries(definition, ...await Promise.all([
      request('/fred/series', { series_id: definition.id }),
      request('/fred/series/observations', { series_id: definition.id, sort_order: 'desc', limit: '14', ...(definition.transform && { units: definition.transform }) }),
    ]))))
    const indicators = settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    if (!indicators.length) {
      throw settled.map(result => result.reason).find(error => error instanceof FredError) ?? new FredError(503, 'FRED_TIMEOUT')
    }
    return { group, indicators, missing: fredGroups[group].length - indicators.length }
  }
  return async function fredGroup(group) {
    const key = apiKey()
    if (!key) throw new FredError(503, 'FRED_CONFIGURATION_MISSING')
    const entry = state.get(group)
    if (entry.pending) return entry.pending
    if (entry.data && clock() < entry.expires) return entry.data
    // A failure is remembered for a minute, so an outage is not asked again by every visitor.
    if (entry.error && clock() < entry.retryAt) throw entry.error
    entry.pending = load(group, key).then(data => {
      Object.assign(entry, { data, expires: clock() + cacheMs, error: null })
      return data
    }, error => {
      const failure = error instanceof FredError ? error : new FredError(502)
      Object.assign(entry, { data: null, error: failure, retryAt: clock() + retryMs })
      throw failure
    }).finally(() => { entry.pending = null })
    return entry.pending
  }
}

/** On only with the default member FRED set: a deployment that narrowed FRED_MEMBER_SERIES does not gain series by upgrading. */
export function configureMemberFredGroups({ configuredSeries = process.env.FRED_MEMBER_SERIES, ...options } = {}) {
  return configuredSeries === undefined ? createFredGroupsProvider(options) : undefined
}
