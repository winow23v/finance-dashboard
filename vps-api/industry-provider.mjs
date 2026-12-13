// Official industry codes for approved members: KSIC from the cached OPEN DART filing (KR, no live DART call) and SIC from
// SEC EDGAR (US). Only the code and its official name leave this module — no segments, summaries or other company data.
// A symbol without a code is simply absent; nothing is inferred.
export function createIndustries({ profiles, sec, waitMs = 6000, maxUs = 30 }) {
  return async items => {
    const kr = [...new Set(items.filter(item => item.market === 'KR' && /^[0-9A-Z]{6}$/.test(item.symbol)).map(item => item.symbol))]
    const us = [...new Set(items.filter(item => item.market === 'US').map(item => item.symbol))].slice(0, maxUs)
    const found = []
    if (profiles && kr.length) {
      const result = await profiles(kr).catch(() => null)
      for (const item of result?.items ?? []) if (item.industry?.code) found.push({ market: 'KR', symbol: item.symbol, system: 'KSIC', code: item.industry.code })
    }
    // SEC requests are spaced by its provider: answer with what arrived in time, the rest stays cached for the next visit.
    let timer
    const deadline = new Promise(resolve => { timer = setTimeout(resolve, waitMs, null) })
    await Promise.all((sec?.industry ? us : []).map(async symbol => {
      const industry = await Promise.race([sec.industry(symbol).catch(() => null), deadline])
      if (industry) found.push({ market: 'US', symbol, system: 'SIC', code: industry.code, ...(industry.name && { name: industry.name }) })
    }))
    clearTimeout(timer)
    return { items: found }
  }
}
