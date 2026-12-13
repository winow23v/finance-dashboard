// Automatic watchlist categories from data the service already holds: the instrument type, the stored company comment
// (sector and themes) and the official KSIC industry code in the DART filing. No imports, so node:test can load it.
// A category is only given when one of those says so; with no data at all the name stays "분류 확인 중".

export const categoryNames = ['반도체', 'AI·소프트웨어', '정보보안', '전력·전선', '원자력·에너지', '자동차·부품', '금융·보험', '바이오·헬스케어',
  'ETF·ETN', '기타', '분류 확인 중'] as const
export type Category = typeof categoryNames[number]
export const PENDING: Category = '분류 확인 중'

export type CategoryEvidence = { segment?: string | null; kind?: 'company' | 'etf'; sector?: string | null; themes?: readonly string[]; ksicCode?: string | null }

// Matched against the stored sector label first, then each theme.
const words: [RegExp, Category][] = [
  [/반도체/, '반도체'], [/보안|전자인증|인증·/, '정보보안'], [/전력|전선/, '전력·전선'], [/원자력|원전|에너지|발전설비/, '원자력·에너지'],
  [/자동차/, '자동차·부품'], [/금융|보험|결제/, '금융·보험'], [/바이오|제약|헬스/, '바이오·헬스케어'], [/소프트웨어|인터넷|플랫폼|IT 서비스|^AI/, 'AI·소프트웨어'],
]
// KSIC code prefixes narrow enough to name a category; wider divisions (전자, 전기장비, 화학 …) stay 기타.
const ksic: [string, Category][] = [
  ['261', '반도체'], ['281', '전력·전선'], ['283', '전력·전선'], ['351', '원자력·에너지'], ['21', '바이오·헬스케어'], ['86', '바이오·헬스케어'],
  ['30', '자동차·부품'], ['582', 'AI·소프트웨어'], ['620', 'AI·소프트웨어'], ['63', 'AI·소프트웨어'], ['64', '금융·보험'], ['65', '금융·보험'], ['66', '금융·보험'],
]
const matching = (text: string) => words.filter(([pattern]) => pattern.test(text)).map(([, category]) => category)

/** `primary` is the one place a name is counted; `tags` are the other categories the same evidence names. */
export function categorize({ segment, kind, sector, themes = [], ksicCode }: CategoryEvidence): { primary: Category; tags: Category[] } {
  if (segment === 'ETF' || segment === 'ETN' || kind === 'etf') return { primary: 'ETF·ETN', tags: [] }
  const code = ksicCode && /^\d{2,5}$/.test(ksicCode) ? ksicCode : null
  // 지주회사(64992) is filed under finance whatever the group makes, so it says nothing about the business.
  const official = code && !code.startsWith('64992') ? ksic.find(([prefix]) => code.startsWith(prefix))?.[1] : undefined
  const found = [...new Set([...(sector ? matching(sector) : []), ...themes.flatMap(matching), ...(official ? [official] : [])])]
  if (found.length) return { primary: found[0], tags: found.slice(1) }
  return { primary: sector || themes.length || code ? '기타' : PENDING, tags: [] }
}
