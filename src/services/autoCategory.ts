// Watchlist classification, two independent things: the representative industry (one per name, used for grouping and
// counts) and related themes (shown beside it). The industry comes from the official filing code first (KSIC for KR, SIC
// for US), then the stored industry label; a theme never decides or overrides it. No imports, so node:test can load it.

export const categoryNames = ['반도체', 'IT 하드웨어', 'AI·소프트웨어', '정보보안', '전력·전선', '원자력·에너지', '자동차·부품', '금융·보험', '바이오·헬스케어',
  'ETF·ETN', '기타', '분류 확인 중'] as const
export type Category = typeof categoryNames[number]
export const PENDING: Category = '분류 확인 중'

export type CategoryEvidence = {
  /** 'US:DELL' style; used for the public theme table and the US fund list. */
  key?: string; segment?: string | null; kind?: 'company' | 'etf'
  ksicCode?: string | null; sicCode?: string | null
  /** Stored industry label (not a theme). */
  sector?: string | null
  themes?: readonly string[]
}
export type Classification = { primary: Category; basis: 'fund' | 'official' | 'label' | 'none'; themes: string[] }

// US funds the service itself lists or collects: they have no SIC code.
export const usFunds = new Set(['VOO', 'SCHD', 'XLK', 'XLC', 'XLY', 'XLP', 'XLE', 'XLF', 'XLV', 'XLI', 'XLB', 'XLU', 'XLRE'].map(symbol => 'US:' + symbol))
// Themes every member may see. Written from general knowledge of the company's business, not checked against a filing.
const publicThemes: Record<string, readonly string[]> = { 'US:DELL': ['AI 서버', '데이터센터'] }

// Code prefixes narrow enough to name a category; anything wider or unlisted stays 기타.
const ksic: [string, Category][] = [
  ['261', '반도체'], ['263', 'IT 하드웨어'], ['264', 'IT 하드웨어'], ['281', '전력·전선'], ['283', '전력·전선'], ['351', '원자력·에너지'],
  ['21', '바이오·헬스케어'], ['86', '바이오·헬스케어'], ['30', '자동차·부품'], ['582', 'AI·소프트웨어'], ['620', 'AI·소프트웨어'], ['63', 'AI·소프트웨어'],
  ['64', '금융·보험'], ['65', '금융·보험'], ['66', '금융·보험'],
]
const sic: [string, Category][] = [
  ['3674', '반도체'], ['357', 'IT 하드웨어'], ['737', 'AI·소프트웨어'], ['3612', '전력·전선'], ['3613', '전력·전선'], ['3643', '전력·전선'],
  ['131', '원자력·에너지'], ['138', '원자력·에너지'], ['291', '원자력·에너지'], ['371', '자동차·부품'],
  ['60', '금융·보험'], ['61', '금융·보험'], ['62', '금융·보험'], ['63', '금융·보험'], ['64', '금융·보험'],
  ['283', '바이오·헬스케어'], ['384', '바이오·헬스케어'], ['80', '바이오·헬스케어'],
]
const labels: [RegExp, Category][] = [
  [/반도체/, '반도체'], [/하드웨어/, 'IT 하드웨어'], [/보안|전자인증|인증·/, '정보보안'], [/전력|전선/, '전력·전선'], [/원자력|원전|에너지|발전설비/, '원자력·에너지'],
  [/자동차/, '자동차·부품'], [/금융|보험|결제/, '금융·보험'], [/바이오|제약|헬스/, '바이오·헬스케어'], [/소프트웨어|인터넷|플랫폼|IT 서비스/, 'AI·소프트웨어'],
]
const byCode = (table: [string, Category][], code: string) => table.find(([prefix]) => code.startsWith(prefix))?.[1]
const clean = (code: string | null | undefined) => code && /^\d{2,5}$/.test(code) ? code : null

export function categorize({ key, segment, kind, ksicCode, sicCode, sector, themes = [] }: CategoryEvidence): Classification {
  const related = [...new Set([...(key ? publicThemes[key] ?? [] : []), ...themes])]
  const answer = (primary: Category, basis: Classification['basis']) => ({ primary, basis, themes: related })
  if (segment === 'ETF' || segment === 'ETN' || kind === 'etf' || (key && usFunds.has(key))) return answer('ETF·ETN', 'fund')
  const korean = clean(ksicCode), american = clean(sicCode)
  // 지주회사(KSIC 64992) is filed under finance whatever the group makes, so it says nothing about the business.
  const official = korean && !korean.startsWith('64992') ? byCode(ksic, korean) : american ? byCode(sic, american) : undefined
  if (official) return answer(official, 'official')
  const labelled = sector ? labels.find(([pattern]) => pattern.test(sector))?.[1] : undefined
  if (labelled) return answer(labelled, 'label')
  return korean || american ? answer('기타', 'official') : sector ? answer('기타', 'label') : answer(PENDING, 'none')
}
