// Daily bars each indicator needs before it is computed (otherwise it stays N/A, never estimated from fewer bars).
// EMA/SMA n: n closes. RSI 14: 15 closes (14 changes). MACD 12/26/9: the line needs 26 closes, its signal 9 more line values.
export const indicatorRequirements = [
  { label: 'EMA 20', bars: 20 }, { label: 'EMA 50', bars: 50 }, { label: 'EMA 100', bars: 100 }, { label: 'EMA 200', bars: 200 },
  { label: 'SMA 365', bars: 365 }, { label: 'RSI 14', bars: 15 }, { label: 'MACD 12/26/9', bars: 34 },
  { label: '거래량 20일 평균', bars: 20 }, { label: '거래량 50일 평균', bars: 50 },
] as const

export function indicatorCoverage(available: number) {
  return indicatorRequirements.map(item => ({ ...item, available, ready: available >= item.bars }))
}
