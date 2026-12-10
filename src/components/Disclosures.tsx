import { useState } from 'react'
import { isNumber, isRecord } from '../services/apiFinanceService'
import { createRequestCache } from '../services/requestCache'
import { usePublicData } from '../services/usePublicData'

// Recent OPEN DART filings inside the stock detail. The standalone DART search page was removed (2026-12-10); the
// backend search route stays because this panel resolves the company by stock code through it.

const path = '/api/v1/disclosures/kr'
const metricNames = { revenue: '매출액', operatingIncome: '영업이익', netIncome: '당기순이익' }
const periods = { annual: '연간', q1: '1분기', half: '반기', q3: '3분기', quarter: '분기' }
const statements = { consolidated: '연결', separate: '별도', 'entity-wide': '기업 전체' }

type Company = { id: string; name: string; ticker?: string }
type Filing = { id: string; title: string; filedAt: string; reportEnd?: string; amended: boolean; url: string }
type Financial = {
  metric: keyof typeof metricNames; statement: keyof typeof statements; period: keyof typeof periods
  value: string | number; unit: string; filingId: string; year?: string; start?: string; end?: string; basis?: string
}

function company(value: unknown): value is Company {
  return isRecord(value) && typeof value.id === 'string' && /^\d{8,10}$/.test(value.id)
    && typeof value.name === 'string' && (value.ticker === undefined || typeof value.ticker === 'string')
}

function filing(value: unknown): value is Filing {
  return isRecord(value) && typeof value.id === 'string' && typeof value.title === 'string'
    && typeof value.filedAt === 'string' && (value.reportEnd === undefined || typeof value.reportEnd === 'string')
    && typeof value.amended === 'boolean' && typeof value.url === 'string'
    && /^https:\/\/dart\.fss\.or\.kr\/dsaf001\/main\.do\?rcpNo=\d{14}$/.test(value.url)
}

function financial(value: unknown): value is Financial {
  return isRecord(value) && typeof value.metric === 'string' && Object.hasOwn(metricNames, value.metric)
    && typeof value.period === 'string' && Object.hasOwn(periods, value.period)
    && typeof value.statement === 'string' && Object.hasOwn(statements, value.statement)
    && (isNumber(value.value) || (typeof value.value === 'string' && /^-?\d+$/.test(value.value)))
    && typeof value.unit === 'string' && /^[A-Z]{3}$/.test(value.unit) && typeof value.filingId === 'string'
    && (value.year === undefined || typeof value.year === 'string')
    && (value.start === undefined || typeof value.start === 'string')
    && (value.end === undefined || typeof value.end === 'string')
    && (value.basis === undefined || typeof value.basis === 'string')
}

function parseSearch(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.companies) || !value.companies.every(company)) throw new Error('Invalid company search')
  return { companies: value.companies, total: Number.isSafeInteger(value.total) && Number(value.total) >= value.companies.length ? Number(value.total) : undefined }
}
function parseDetail(value: unknown) {
  if (!isRecord(value) || !company(value.company) || !Array.isArray(value.filings) || !value.filings.every(filing)
    || !Array.isArray(value.financials) || !value.financials.every(financial)) throw new Error('Invalid disclosures')
  return { company: value.company, filings: value.filings, financials: value.financials,
    filingsError: typeof value.filingsError === 'string',
    financialsError: typeof value.financialsError === 'string' }
}

const searchCache = createRequestCache<ReturnType<typeof parseSearch>>(24, 5 * 60_000)
const detailCache = createRequestCache<ReturnType<typeof parseDetail>>(16, 5 * 60_000)
export function StockDisclosures({ symbol }: { symbol: string }) {
  const [shown, setShown] = useState(false)
  const search = usePublicData(shown ? path + '?' + new URLSearchParams({ q: symbol }) : undefined,
    0, parseSearch, 15_000, false, searchCache)
  const matches = search?.data?.companies.filter(company => company.ticker === symbol) ?? []
  const corpCode = matches.length === 1 ? matches[0].id : undefined
  const detail = usePublicData(corpCode ? path + '?' + new URLSearchParams({ corpCode }) : undefined,
    0, parseDetail, 15_000, false, detailCache)
  return <details className="technical-detail-group" onToggle={event => { if (event.currentTarget.open) setShown(true) }}>
    <summary>최근 기업 공시</summary>
    {shown && (search?.data === null || detail?.data === null || detail?.data?.filingsError
      ? <p role="status">OPEN DART 공시를 조회하지 못했습니다.</p>
      : search?.data && !corpCode ? <p role="status">이 종목과 일치하는 공시 기업이 없습니다.</p>
        : !detail?.data ? <p role="status">공시를 불러오는 중입니다.</p>
          : detail.data.filings.length === 0 ? <p role="status">최근 90일 공시가 없습니다.</p>
            : <ul className="disclosure-list">{detail.data.filings.slice(0, 5).map(filing => <li key={filing.id}>
              <a href={filing.url}>{filing.title}</a> · <time dateTime={filing.filedAt}>{filing.filedAt}</time>
              {/(?:^|\])\s*(?:주요사항보고서|사업보고서|반기보고서|분기보고서)/u.test(filing.title) && ' · 주요·정기 보고'}
              {filing.amended && ' · 정정'}
            </li>)}</ul>)}
  </details>
}
