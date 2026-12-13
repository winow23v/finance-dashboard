// 배포 후 확인용. 운영 사이트에 소유자(관리자) 계정으로 로그인한 탭의 개발자 도구 콘솔에 붙여 넣어 실행합니다.
// GET 요청만 보내며 토큰은 출력하지 않습니다. 출력된 JSON(클립보드에 복사됨)만 전달해 주세요.
(async () => {
  const api = 'https://fin-api.winowlab.com/api/v1/'
  const key = Object.keys(localStorage).find(name => /^sb-.+-auth-token$/.test(name))
  const token = key && JSON.parse(localStorage.getItem(key))?.access_token
  if (!token) return console.log('로그인 세션을 찾지 못했습니다.')
  const get = async path => {
    const started = performance.now()
    try {
      const response = await fetch(api + path, { headers: { Authorization: 'Bearer ' + token } })
      const body = await response.json().catch(() => null)
      const ms = Math.round(performance.now() - started)
      return response.ok ? { ms, body } : { ms, error: response.status, code: body?.code ?? null }
    } catch { return { error: 'network' } }
  }
  const pick = (value, map) => value.error ? value : { ms: value.ms, ...map(value.body) }
  const out = { checkedAt: new Date().toISOString() }
  // P0: 지수 현재값 + 전일 종가(토스 일봉) 기준 등락, 장 상태, 국고채
  out.indices = pick(await get('toss/kr/indicators'), v => ({ session: v.session, rows: v.indicators.map(row => ({ symbol: row.symbol, value: row.value,
    observedAt: row.observedAt, tradingDate: row.tradingDate, previousTradingDate: row.previousTradingDate, previousClose: row.previousClose,
    change: row.change, changePercent: row.changePercent, changeError: row.changeError })) }))
  for (const symbol of ['KOSPI', 'KOSDAQ']) {
    out['intraday' + symbol] = pick(await get(`toss/kr/indicators/${symbol}/candles?interval=1m`), v => ({ tradingDate: v.tradingDate, bars: v.bars.length,
      first: v.bars[0]?.time ?? null, last: v.bars.at(-1)?.time ?? null, lastClose: v.bars.at(-1)?.close ?? null }))
    out['daily' + symbol] = pick(await get(`toss/kr/indicators/${symbol}/candles?interval=1d&count=5`), v => ({ last5: v.bars.map(bar => [bar.tradingDate, bar.close]) }))
  }
  // 시장 수급·업종 (null = 공급자 미제공)
  out.sectorsFlows = pick(await get('market/kr/sectors'), v => ({ tradingDate: v.tradingDate, flows: v.flows, sectors: v.sectors.length,
    top3: v.sectors.slice(0, 3).map(row => [row.name, row.changePercent, row.turnover]) }))
  // KRX 확정 종가 지수와 비교용
  out.krxIndices = pick(await get('market/snapshot'), v => ({ quotes: (v.data?.quotes ?? v.quotes ?? []).filter(q => q.market === 'KR')
    .map(q => [q.id, q.price, q.change, q.changePercent, q.tradingDate, q.status]) }))
  // 공급자 상태 (ECOS/DART/FRED/SEC 등)
  out.providers = pick(await get('admin/providers'), v => ({ rows: (v.providers ?? v.rows ?? []).map(row => ({ id: row.id ?? row.provider, status: row.status,
    lastSuccessAt: row.lastSuccessAt ?? null, lastAttemptAt: row.lastAttemptAt ?? row.attemptedAt ?? null, errorCode: row.errorCode ?? row.lastErrorCode ?? null,
    responseMs: row.responseMs ?? null, retryAfter: row.retryAfter ?? null })) }))
  const text = JSON.stringify(out, null, 1)
  console.log(text)
  if (typeof copy === 'function') copy(text)
})()
