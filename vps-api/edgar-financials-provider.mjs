// US company analysis from SEC XBRL "company facts" (annual 10-K values only). Pure mapping/arithmetic;
// anything not reported in the filing is "산출 불가" rather than estimated.
const tags = {
  revenue: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet'],
  operatingIncome: ['OperatingIncomeLoss'],
  netIncome: ['NetIncomeLoss'],
  operatingCashFlow: ['NetCashProvidedByUsedInOperatingActivities'],
  capex: ['PaymentsToAcquirePropertyPlantAndEquipment'],
  equity: ['StockholdersEquity'],
  liabilities: ['Liabilities'],
  dividends: ['PaymentsOfDividends', 'PaymentsOfDividendsCommonStock'],
  buybacks: ['PaymentsForRepurchaseOfCommonStock'],
}
const yearMs = 365 * 86_400_000

function annualSeries(facts, names, instant = false) {
  for (const name of names) {
    const rows = facts?.['us-gaap']?.[name]?.units?.USD
    if (!Array.isArray(rows)) continue
    const byEnd = new Map()
    for (const row of rows) {
      if (row?.form !== '10-K' && row?.form !== '10-K/A') continue
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.end ?? '') || !Number.isFinite(row.val)) continue
      if (!instant) {
        const span = Date.parse(row.end) - Date.parse(row.start ?? '')
        if (!(span > yearMs * 0.9 && span < yearMs * 1.1)) continue
      }
      const prior = byEnd.get(row.end)
      if (!prior || row.filed > prior.filed) byEnd.set(row.end, row)
    }
    if (byEnd.size) return new Map([...byEnd].map(([end, row]) => [end, row.val]))
  }
  return new Map()
}
const pct = (a, b) => b > 0 && a !== null && b !== null ? a / b * 100 : null
const fmtPct = value => value === null ? null : value.toFixed(1) + '%'
const fmtUsd = value => '$' + new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(value)

export function buildUsAnalysis(companyFacts, symbol, now = new Date()) {
  const facts = companyFacts?.facts
  const series = Object.fromEntries(Object.entries(tags).map(([key, names]) => [key, annualSeries(facts, names, key === 'equity' || key === 'liabilities')]))
  const ends = [...series.revenue.keys()].sort().slice(-4)
  if (!ends.length) return null
  const at = (key, end) => series[key].get(end) ?? null
  const latest = ends.at(-1)
  const previous = ends.at(-2)
  const annual = ends.map(end => {
    const ocf = at('operatingCashFlow', end), capex = at('capex', end)
    return { year: end.slice(0, 4), revenue: at('revenue', end), operatingIncome: at('operatingIncome', end), netIncome: at('netIncome', end),
      freeCashFlow: ocf !== null && capex !== null ? ocf - Math.abs(capex) : null }
  })
  const last = annual.at(-1)
  const growth = previous && at('revenue', previous) > 0 ? (at('revenue', latest) / at('revenue', previous) - 1) * 100 : null
  const opMargin = pct(last.operatingIncome, last.revenue)
  const netMargin = pct(last.netIncome, last.revenue)
  const fcfMargin = last.freeCashFlow !== null ? pct(last.freeCashFlow, last.revenue) : null
  const eq = at('equity', latest), eqPrev = previous ? at('equity', previous) : null
  const roe = eq !== null && eqPrev !== null && eq + eqPrev > 0 && last.netIncome !== null ? last.netIncome / ((eq + eqPrev) / 2) * 100 : null
  const debt = eq !== null && eq > 0 && at('liabilities', latest) !== null ? at('liabilities', latest) / eq * 100 : null
  const cashRatio = last.netIncome > 0 && at('operatingCashFlow', latest) !== null ? at('operatingCashFlow', latest) / last.netIncome : null
  const div = at('dividends', latest), buy = at('buybacks', latest)
  const row = (label, value, note) => ({ label, value: value ?? '산출 불가', ...(note ? { note } : {}) })
  const status = values => values.every(v => v !== null) ? 'available' : values.some(v => v !== null) ? 'partial' : 'unavailable'
  const q = (id, title, values, summary, metrics, reason) => ({ id, title, status: status(values), summary: status(values) === 'unavailable' ? '10-K XBRL에서 필요한 항목을 찾지 못했습니다.' : summary,
    metrics, ...(status(values) === 'available' ? {} : { reason: reason ?? '일부 XBRL 항목 미보고' }) })
  return {
    symbol, market: 'US', currency: 'USD', asOf: latest, collectedAt: companyFacts.staleSince ?? now.toISOString(),
    ...(companyFacts.staleSince && { stale: true, staleReason: companyFacts.staleReason }),
    sources: [{ name: 'SEC EDGAR XBRL (10-K)', url: 'https://www.sec.gov/edgar/sec-api-documentation' }],
    questions: [
      { id: 1, title: '무엇으로 돈을 버는가?', status: 'unavailable', summary: '사업부문별 매출은 10-K 본문·주석(세그먼트)이 필요해 아직 수집하지 않습니다.', metrics: [], reason: '세그먼트 데이터 미수집' },
      q(2, '성장은 어디서 오는가?', [growth, opMargin], '전년 대비 매출 성장과 영업이익률입니다.', [row('매출 성장률', fmtPct(growth)), row('영업이익률', fmtPct(opMargin))]),
      q(3, '투자한 돈이 성과를 내는가?', [roe, netMargin], '평균 자기자본 대비 순이익과 순이익률입니다.', [row('ROE', fmtPct(roe)), row('순이익률', fmtPct(netMargin)), row('ROIC', null, '투하자본 기준 미확정')], 'ROIC는 계산하지 않습니다'),
      q(4, '이익이 현금으로 들어오는가?', [cashRatio, fcfMargin], '영업현금흐름과 잉여현금흐름(영업CF − 유형자산 취득)입니다.',
        [row('영업CF/순이익', cashRatio === null ? null : cashRatio.toFixed(2) + '배'), row('FCF', last.freeCashFlow === null ? null : fmtUsd(last.freeCashFlow)), row('FCF 마진', fmtPct(fcfMargin))]),
      q(5, '성장을 감당할 자금이 있는가?', [debt], '총부채 ÷ 자기자본입니다.', [row('부채비율', fmtPct(debt))], '자본이 0 이하이거나 미보고'),
      q(6, '성과가 주주에게 돌아오는가?', [div, buy], '배당과 자사주 매입 지급액입니다.', [row('배당 지급', div === null ? null : fmtUsd(Math.abs(div))), row('자사주 매입', buy === null ? null : fmtUsd(Math.abs(buy)))]),
      { id: 7, title: '현재 주가는 저평가인가, 적정 가치 범위는?', status: 'unavailable', summary: '미국 종목의 시가총액·주식수 근거를 연결하지 않아 PER·PBR을 계산하지 않습니다.', metrics: [], reason: '시가총액/주식수 공급원 미연결' },
      { id: 8, title: '포지션 청산·수급 충격 위험은?', status: 'unavailable', summary: '공매도·보유 현황 데이터가 필요합니다.', metrics: [], reason: '공매도·보유현황 공급원 미확보' },
    ],
    annual, valuation: null,
  }
}
