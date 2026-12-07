// Test-only synthetic accounts. Exercise the existing backend engine, never ship sample values.
export function fundamentalInput() {
  const issue = { symbol: '005930', market: 'KOSPI', isin: 'KR7005930003', shareClass: '보통주', asOf: '2023-11-27' }
  const corpCode = '99900001'
  function account(id, value, previous) {
    const balance = ['closingParentEquity', 'equity', 'liabilities'].includes(id)
    const opening = id.startsWith('opening')
    const cash = id === 'operatingCashFlow' || id.endsWith('Acquisitions')
    const amount = value => ({ value: value == null ? null : String(value), status: value == null ? 'missing' : 'reported' })
    return { id, current: amount(value), previous: amount(previous), quality: 'reported',
      basis: balance ? 'point-in-time' : opening ? 'opening-balance' : 'annual',
      statement: balance ? 'BS' : opening ? 'SCE' : cash ? 'CF' : 'IS',
      original: { accountId: 'fixture_' + id, name: id }, currency: 'KRW', unit: 'currency-unit' }
  }
  const report = year => ({ year: String(year), period: 'annual', status: 'available', reportCode: '11011', scope: 'CFS',
    fiscalEnd: year + '-12-31', receipt: { id: (year + 1) + '0328000001', filedAt: (year + 1) + '-03-28' },
    collectedAt: '2026-11-26T00:00:00Z', source: { name: 'Synthetic test only', url: 'https://opendart.fss.or.kr/' },
    incomePeriods: { IS: { current: { start: year + '-01-01', end: year + '-12-31' },
      previous: { start: (year - 1) + '-01-01', end: (year - 1) + '-12-31' } } },
    accounts: [account('revenue', 120, 100), account('operatingIncome', 24), account('parentNetIncome', 20),
      account('netIncome', 50), account('openingParentEquity', 60), account('closingParentEquity', 100),
      account('equity', 200), account('liabilities', 70), account('operatingCashFlow', 30),
      account('propertyPlantEquipmentAcquisitions', -11), account('intangibleAcquisitions', 7)] })
  return { evaluationDate: '2026-11-27', financials: { mapping: { issue, issueAsOf: issue.asOf,
    status: 'exact-code', issuer: { corpCode, name: 'Synthetic only' }, sector: 'non-financial' },
    years: [report(2025), report(2024), report(2023)] },
    market: { currency: 'KRW', coverage: { status: 'verified', corpCode, asOf: '2026-11-27', issues: [issue] },
      issues: [{ ...issue, corpCode, mappingStatus: 'verified', marketCap: 200,
        source: 'KRX OPEN API', tradingDate: '2026-11-27', listedShares: 1, close: 200 }] } }
}
