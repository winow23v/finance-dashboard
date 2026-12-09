import { FinancialTooltip } from './FinancialTooltip'
import { financialPercent, financialRate } from '../services/financialNumbers'
import { memberDataEpoch } from '../services/memberTransport'
import { CompactMarketQuote } from './CompactMarketQuote'
import { IndexCarousel } from './IndexCarousel'
import { LoadingSkeleton } from "./LoadingSkeleton"
import { useEffect, useRef, useId, useState } from 'react'
import { Info, X } from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { isNumber, isRecord } from '../services/apiFinanceService'

import { createRequestCache } from '../services/requestCache'
import { guestPreferences } from '../storage/guestStorage'
import { usePublicData } from '../services/usePublicData'

const pairs = ['USD/KRW', 'EUR/KRW', 'USD/JPY']
const currencies = ['KRW', 'USD', 'JPY', 'EUR', 'CNY', 'GBP', 'CHF', 'AUD', 'CAD'] as const
type Currency = typeof currencies[number]
const maxCurrencies = 5
const fxKey = 'finance.fx'

function isCurrency(value: unknown): value is Currency {
  return currencies.some(code => code === value)
}

function loadPreferences() {
  const stored = guestPreferences.load(fxKey)
  const value = isRecord(stored) ? stored : {}
  const reference = isCurrency(value.reference) ? value.reference : 'KRW'
  const selected = Array.isArray(value.selected)
    ? [...new Set(value.selected.filter(isCurrency))].filter(code => code !== reference).slice(0, maxCurrencies)
    : []
  const defaults: Currency[] = ['USD', 'JPY', 'EUR']
  return { reference, selected: selected.length ? selected : defaults.filter(code => code !== reference), yen100: value.yen100 !== false }
}
const periods = { '1W': '7일', '1M': '1개월', '3M': '3개월', '1Y': '1년' }
const detailFormat = new Intl.NumberFormat('ko-KR', { maximumSignificantDigits: 15 })
const historyPath = (pair: string, period: keyof typeof periods) => {
  const [base, quote] = pair.split('/')
  return '/api/v1/fx/history?' + new URLSearchParams({ base, quote, period })
}

type Point = { observationDate: string; rate: number }
type Rate = {
  base: string; quote: string; unit: string; rate: number | null; observationDate: string | null
  collectedAt: string; status: 'unavailable' | 'published_today' | 'previous_publication'; calculated: boolean
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
}
function isPoint(value: unknown): value is Point {
  return isRecord(value) && isDate(value.observationDate) && isNumber(value.rate) && value.rate > 0
}
function isRate(value: unknown): value is Rate {
  if (!isRecord(value) || !pairs.includes(`${value.base}/${value.quote}`)
    || value.unit !== `${value.quote} / 1 ${value.base}` || value.kind !== 'reference'
    || typeof value.calculated !== 'boolean' || typeof value.collectedAt !== 'string'
    || !Number.isFinite(Date.parse(value.collectedAt))) return false
  return value.status === 'unavailable' ? value.rate === null && value.observationDate === null
    : (value.status === 'published_today' || value.status === 'previous_publication') && isPoint(value)
}

const refreshErrors: Readonly<Record<string, string>> = {
  PROVIDER_UNAVAILABLE: '공급자 HTTP 오류',
  PROVIDER_CONNECTION_ERROR: '공급자 연결 실패',
  PROVIDER_TIMEOUT: '응답 시간 초과',
  PROVIDER_RATE_LIMITED: '공급자 요청 제한',
  PROVIDER_BUSY: '공급자 처리 중',
  PROVIDER_INVALID_JSON: 'JSON 형식 오류',
  PROVIDER_BODY_ERROR: '응답 본문 오류',
  PROVIDER_RESPONSE_TOO_LARGE: '응답 크기 한도 초과',
  INVALID_PROVIDER_RESPONSE: '관측값 검증 실패',
}

function refreshError(code: unknown) {
  if (typeof code !== 'string') return undefined
  return Object.hasOwn(refreshErrors, code) ? refreshErrors[code] : '공급자 갱신 오류'
}

function parseLatest(data: unknown) {
  if (!isRecord(data) || !Array.isArray(data.rates) || !data.rates.every(isRate)
    || new Set(data.rates.map(rate => `${rate.base}/${rate.quote}`)).size !== pairs.length
    || data.rates.length !== pairs.length) throw new Error('Invalid reference rates')
  const reference = data.reference
  const error = refreshError(data.refreshError)
  if (reference === undefined) return { rates: data.rates, refreshError: error }
  if (!isRecord(reference) || reference.kind !== 'reference' || !isDate(reference.observationDate)
    || typeof reference.collectedAt !== 'string' || !Number.isFinite(Date.parse(reference.collectedAt))
    || (reference.status !== 'published_today' && reference.status !== 'previous_publication') || !isRecord(reference.rates)) {
    throw new Error('Invalid ECB reference table')
  }
  const table: Partial<Record<Currency, Partial<Record<Currency, number | null>>>> = {}
  for (const base of currencies) {
    const row = reference.rates[base]
    if (!isRecord(row)) throw new Error('Invalid ECB currency')
    const values: Partial<Record<Currency, number | null>> = {}
    for (const quote of currencies) {
      if (quote === base) continue
      const rate = row[quote]
      if (rate !== null && (!isNumber(rate) || rate <= 0)) throw new Error('Invalid ECB cross rate')
      values[quote] = rate
    }
    table[base] = values
  }
  return { rates: data.rates, refreshError: error, reference: {
    observationDate: reference.observationDate, collectedAt: reference.collectedAt, status: reference.status, table,
  } }
}
function parseHistory(data: unknown) {
  if (!isRecord(data) || !Array.isArray(data.points) || !data.points.every(isPoint)) throw new Error('Invalid rate history')
  const source = isRecord(data.source) && typeof data.source.agency === 'string' && typeof data.source.name === 'string'
    ? data.source.name + ' · ' + data.source.agency : undefined
  return {
    points: data.points,
    refreshError: refreshError(data.refreshError),
    calculated: data.kind === 'reference' && typeof data.calculated === 'boolean' ? data.calculated : undefined,
    base: typeof data.base === 'string' ? data.base : undefined,
    quote: typeof data.quote === 'string' ? data.quote : undefined,
    period: typeof data.period === 'string' ? data.period : undefined,
    source,
  }
}

const latestCache = createRequestCache<ReturnType<typeof parseLatest>>(3, 15 * 60_000)
const historyCache = createRequestCache<ReturnType<typeof parseHistory>>(25, 15 * 60_000)

function latestRate(latest: ReturnType<typeof parseLatest> | null | undefined, base: Currency, quote: Currency) {
  if (latest?.reference) return {
    ...latest.reference, rate: latest.reference.table[base]?.[quote] ?? null, calculated: base !== 'EUR',
  }
  const legacy = latest?.rates.find(row => row.base === base && row.quote === quote)
  if (legacy) return legacy
  const inverse = latest?.rates.find(row => row.base === quote && row.quote === base)
  if (inverse?.rate != null) return { ...inverse, rate: 1 / inverse.rate, calculated: true }
  const inKrw = latest?.rates.find(row => row.base === 'USD' && row.quote === 'KRW')
  const inYen = latest?.rates.find(row => row.base === 'USD' && row.quote === 'JPY')
  if (base === 'JPY' && quote === 'KRW' && inKrw?.rate != null && inYen?.rate != null && inKrw.observationDate === inYen.observationDate) {
    return { ...inKrw, rate: inKrw.rate / inYen.rate, calculated: true }
  }
}

function basisLabel(code: string, multiplier: number) {
  return code === 'JPY' ? `${multiplier}엔당` : `${multiplier} ${code}당`
}

export default function FxDashboard({ revision, detailed, requestedPair, showSettings, onRefreshReady, onRefreshResult }: {
  revision: number; detailed: boolean; requestedPair?: string; showSettings: boolean; onRefreshReady: (ready: boolean) => void; onRefreshResult?: (key: string, failed: boolean) => void
}) {
  const settings = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (showSettings && settings.current) settings.current.open = true
  }, [showSettings])
  const [preferences, setPreferences] = useState(loadPreferences)
  const { reference, selected, yen100 } = preferences
  const [selection, setPair] = useState(pairs[0])
  const [requestedBase, requestedQuote] = requestedPair?.split('/') ?? []
  const directPair = isCurrency(requestedBase) && isCurrency(requestedQuote) && requestedBase !== requestedQuote
    ? requestedPair : undefined
  const [period, setPeriod] = useState<keyof typeof periods>('1M')
  const latestResult = usePublicData('/api/v1/fx/latest', revision, parseLatest, undefined, true, latestCache)
  const latest = latestResult?.data
  const infoId = useId()
  const tooltipTrigger = matchMedia('(hover: none)').matches ? 'click' : 'hover'
  const pair = directPair ?? selection
  const availablePairs = [...new Set([...pairs, pair, ...selected.map(code => `${code}/${reference}`)])]
  const [base, quote] = pair.split('/')
  const chartResult = usePublicData(detailed ? historyPath(pair, period) : undefined, revision, parseHistory, undefined, true, historyCache)
  const history = chartResult?.data
  const mismatchedHistory = !!history && ((history.base !== undefined && history.base !== base)
    || (history.quote !== undefined && history.quote !== quote)
    || (history.period !== undefined && history.period !== period))
  const chart = history === null || mismatchedHistory ? null : history?.points
  const lastChartDate = chart?.reduce((last, point) => point.observationDate > last ? point.observationDate : last, '')
  const ready = latestResult?.revision === revision && (!detailed || chartResult?.revision === revision)
  useEffect(() => { onRefreshReady(ready) }, [onRefreshReady, ready])
  const refreshFailed = !latest || !!latest.refreshError || !!latestResult?.refreshFailed
    || (detailed && (!chart || !!chartResult?.refreshFailed || !!chartResult?.data?.refreshError))
  useEffect(() => { if (ready) onRefreshResult?.('fx', refreshFailed) }, [ready, refreshFailed, revision, onRefreshResult])
  const chartMultiplier = base === 'JPY' && yen100 ? 100 : 1

  useEffect(() => { guestPreferences.save(fxKey, preferences) }, [preferences])

  return <section className={detailed ? "market-sections" : "market-sections overview-fx"} aria-label="환율">
    {!detailed && <div className="section-heading"><h2>환율</h2></div>}
    <details className="panel fx-settings" ref={settings} hidden={!detailed}>
      <summary>환율 설정</summary>
      <div className="fx-preferences">
        <label>기준 통화 <select value={reference} onChange={event => {
          const value = event.target.value
          if (!isCurrency(value)) return
          setPreferences(previous => {
            const next = previous.selected.filter(code => code !== value)
            return { ...previous, reference: value, selected: next.length ? next : [previous.reference] }
          })
        }}>{currencies.map(code => <option key={code}>{code}</option>)}</select></label>
        <fieldset><legend>표시 통화 · 최대 {maxCurrencies}개</legend>
          <div className="currency-options">{currencies.filter(code => code !== reference).map(code => {
            const checked = selected.includes(code)
            return <label key={code}><input type="checkbox" checked={checked}
              disabled={checked ? selected.length === 1 : selected.length >= maxCurrencies}
              onChange={() => setPreferences(previous => ({ ...previous, selected: checked
                ? previous.selected.filter(item => item !== code) : [...previous.selected, code] }))} /> {code}</label>
          })}</div>
        </fieldset>
        <label><input type="checkbox" checked={yen100} onChange={event => setPreferences({ ...preferences, yen100: event.target.checked })} /> 일본 엔화 100엔 기준</label>
      </div>
    </details>
    {!detailed && <div className="compact-fx-rates">
      <IndexCarousel label="환율" slides={selected.map(code => {
        const name = `${code}/${reference}`
        const row = latestRate(latest, code, reference)
        const multiplier = code === 'JPY' && yen100 ? 100 : 1
        const details = infoId + '-' + code
        const rate = row?.rate
        const unit = reference === 'KRW' ? '원' : reference
        const status = latest?.refreshError ? (rate != null ? '갱신 실패 · 이전 공표값' : '갱신 실패 · ' + latest.refreshError)
          : latestResult?.refreshFailed && latestResult.revision === revision ? '갱신 실패 · 이전 값'
          : refreshError(latestResult?.errorCode)
        // Compare only the same pair in the existing chart feed, after matching
        // its latest observation and unscaled value to the reference card.
        const observationDate = row?.observationDate
        const history = historyCache.read(JSON.stringify([memberDataEpoch(), historyPath(name, period), revision]))
        const points = history?.points
        const previous = rate != null && observationDate && !history?.refreshError
          && (history?.base === undefined || history.base === code)
          && (history?.quote === undefined || history.quote === reference)
          && (history?.period === undefined || history.period === period)
          && points?.some(point => point.observationDate === observationDate && Math.abs(point.rate / rate - 1) < 1e-8)
          ? points.filter(point => point.observationDate < observationDate).sort((a, b) => b.observationDate.localeCompare(a.observationDate))[0] : undefined
        return { label: name, content: <CompactMarketQuote market="FX" title={<><a href={'#economy/fx/' + name}>{name}</a>{multiplier === 100 && <small>{basisLabel(code, multiplier)}</small>}</>}
          action={<button type="button" className="fx-info-button" popoverTarget={details} aria-controls={details}
            aria-label={name + ' 환율 정보'}><Info size={17} aria-hidden="true" /></button>}
          footer={<>
          <div className="panel fx-info-popover" id={details} popover="auto" role="group" aria-labelledby={details + '-title'}>
            <div className="section-heading">
              <h4 id={details + '-title'}>{name} 환율 정보</h4>
              <button type="button" className="fx-info-button" popoverTarget={details} popoverTargetAction="hide"
                aria-label="환율 정보 닫기"><X size={17} aria-hidden="true" /></button>
            </div>
            <dl className="observation-dates">
              <div><dt>관측일</dt><dd>{row?.observationDate ? <time dateTime={row.observationDate}>{row.observationDate}</time> : '확인 불가'}</dd></div>
              <div><dt>공표 상태</dt><dd>{row ? row.status === 'previous_publication' ? '이전 공표 기준환율' : '최근 공표 기준환율' : '확인 불가'}</dd></div>
              {latest?.refreshError && <div><dt>갱신 실패 원인</dt><dd>{latest.refreshError}</dd></div>}
              <div><dt>계산 방식</dt><dd>{rate == null ? '확인 불가' : row?.calculated ? '같은 관측일의 교차환율' : '공표 기준환율'}</dd></div>
              {rate != null && <div><dt>상세 수치</dt><dd>1 {code} = {detailFormat.format(rate)} {unit}
                {multiplier === 100 && <><br />100 {code} = {detailFormat.format(rate * multiplier)} {unit}</>}</dd></div>}
            </dl>
          </div>
          </>}>
          <strong className="economic-value">
            {rate != null ? <>{financialRate(rate * multiplier, reference)} <span>{unit}</span></>
              : latest === undefined ? <LoadingSkeleton message="환율을 불러오는 중입니다." shape="value" /> : latest === null ? '조회 불가' : '공표 관측값 없음'}
          </strong>
          {rate != null && previous && <small className="change">{financialRate((rate - previous.rate) * multiplier, reference, true)} {unit}
              {' ('}{financialPercent((rate / previous.rate - 1) * 100, true)})</small>}
          {rate != null && row?.observationDate && <small className="quote-basis"><time dateTime={row.observationDate}>{row.observationDate}</time> {row.calculated ? '교차 계산' : '공표'} · Frankfurter</small>}
          {status && <small className="fx-quote-state" role="status">{status}</small>}
        </CompactMarketQuote> }
      })} />
    </div>}
    {detailed && <div className="panel chart-panel">
      <div className="panel-heading">
        <div><h2>환율 추이</h2><p>{pair} · {basisLabel(base, chartMultiplier)} {quote === 'KRW' ? '원' : quote}</p></div>
        <div className="chart-selects"><select aria-label="통화쌍 선택" value={pair} onChange={event => {
          if (directPair) location.hash = 'economy/fx/' + event.target.value
          else setPair(event.target.value)
        }}>
          {availablePairs.map(name => <option key={name}>{name}</option>)}
        </select></div>
      </div>
      <details className="chart-note">
        <summary>환율 데이터 기준</summary>
        <dl className="observation-dates">
          <div><dt>단위</dt><dd>{basisLabel(base, chartMultiplier)} {quote === 'KRW' ? '원' : quote}</dd></div>
          <div><dt>산출 방식</dt><dd>{!lastChartDate || history?.calculated === undefined ? '미확인'
            : history.calculated ? '같은 관측일의 교차환율' : '공표 기준환율'}</dd></div>
          {lastChartDate && history?.source && <div><dt>출처</dt><dd>{history.source}</dd></div>}
          {lastChartDate && <div><dt>이력 마지막 관측일</dt><dd><time dateTime={lastChartDate}>{lastChartDate}</time></dd></div>}
        </dl>
      </details>
      <div className="chart-toolbar"><div className="periods" role="group" aria-label="환율 기간">
        {(Object.keys(periods) as (keyof typeof periods)[]).map(value =>
          <button key={value} aria-pressed={value === period} onClick={() => setPeriod(value)}>{periods[value]}</button>)}
      </div></div>
      {(chartResult?.data?.refreshError || chartResult?.refreshFailed) && <p className="chart-note data-message" data-state="stale" role="status">
        갱신 실패 · 이전 공표 이력{chartResult?.data?.refreshError && ` (${chartResult.data.refreshError})`}
      </p>}
      <div className="chart-body">
        {chart === undefined ? <LoadingSkeleton message="환율 추이를 불러오는 중입니다." shape="chart" contained />
          : !chart?.length ? <p className="state data-message" data-state={chart === null ? 'error' : 'empty'} role="status">{chart === null ? refreshError(chartResult?.errorCode) ?? '조회 불가' : '표시할 관측값 없음'}</p>
          : <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <AreaChart accessibilityLayer title="공표 기준환율 추이" data={chart.map(point => ({ ...point, rate: point.rate * chartMultiplier, dateTime: Date.parse(point.observationDate) }))} margin={{ top: 10, right: 12, left: 12, bottom: 8 }}>
              <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="4 5" />
              <XAxis dataKey="dateTime" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={date => new Date(date).toISOString().slice(5, 10)} minTickGap={28} tick={{ fill: 'var(--muted)', fontSize: 12 }} />
              <YAxis orientation="right" width={65} domain={['auto', 'auto']} tickFormatter={value => financialRate(value, quote)} tick={{ fill: 'var(--muted)', fontSize: 12 }} />
              <Tooltip trigger={tooltipTrigger} isAnimationActive={false} wrapperClassName="terminal-chart-tooltip" allowEscapeViewBox={{ x: false, y: false }} content={props => <FinancialTooltip {...props}
                formatDate={date => new Date(Number(date)).toISOString().slice(0, 10)}
                formatValue={value => typeof value === 'number' ? financialRate(value, quote) + ' ' + (quote === 'KRW' ? '원' : quote) : '자료 부족'} />} />
              <Area name={pair} dataKey="rate" stroke="var(--accent)" fill="var(--accent)" fillOpacity={0.09} isAnimationActive={false} dot={chart.length === 1} />
            </AreaChart>
          </ResponsiveContainer>}
      </div>
      {!!chart?.length && <details className="chart-note chart-data">
        <summary>환율 관측값 표</summary>
        <div className="chart-data-scroll" tabIndex={0} role="region" aria-label={pair + ' 환율 관측값 표'}>
          <table>
            <caption className="sr-only">{pair} · {basisLabel(base, chartMultiplier)} 공표 기준환율</caption>
            <thead><tr><th scope="col">관측일</th><th scope="col">기준환율 ({quote === 'KRW' ? '원' : quote})</th></tr></thead>
            <tbody>{chart.map(point => <tr key={point.observationDate}>
              <th scope="row"><time dateTime={point.observationDate}>{point.observationDate}</time></th>
              <td>{financialRate(point.rate * chartMultiplier, quote)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details>}
    </div>}
  </section>
}
