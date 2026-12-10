import type { MarketSymbol } from '../types/marketSymbol'

// Optional examples, offered per default group and added only when the user asks. Each KR code is checked against the
// current KRX listing (code and name must both match) before it is added; a mismatch is skipped and reported.
// These are well-known listed companies commonly associated with the theme, not recommendations.
export type PresetCandidate = { listing: MarketSymbol; name: string }
const kr = (symbol: string, name: string): PresetCandidate => ({ listing: { market: 'KR', exchange: 'XKRX', symbol }, name })
const us = (symbol: string, exchange: string, name: string): PresetCandidate => ({ listing: { market: 'US', exchange, symbol }, name })

export const workspacePresets: Record<string, PresetCandidate[]> = {
  '반도체·AI': [kr('005930', '삼성전자'), kr('000660', 'SK하이닉스'), kr('042700', '한미반도체')],
  '전력 인프라': [kr('267260', 'HD현대일렉트릭'), kr('010120', 'LS ELECTRIC'), kr('298040', '효성중공업')],
  '원자력·에너지': [kr('034020', '두산에너빌리티'), kr('052690', '한전기술'), kr('015760', '한국전력')],
  '사이버보안': [kr('053800', '안랩'), kr('263860', '지니언스')],
  '방산·우주항공': [kr('012450', '한화에어로스페이스'), kr('079550', 'LIG넥스원'), kr('047810', '한국항공우주')],
  '조선·해양': [kr('329180', 'HD현대중공업'), kr('042660', '한화오션'), kr('010140', '삼성중공업')],
  '이차전지': [kr('373220', 'LG에너지솔루션'), kr('006400', '삼성SDI'), kr('247540', '에코프로비엠')],
  '바이오·헬스케어': [kr('207940', '삼성바이오로직스'), kr('068270', '셀트리온'), kr('196170', '알테오젠')],
  '금융·보험': [kr('105560', 'KB금융'), kr('055550', '신한지주'), kr('032830', '삼성생명')],
  '로봇·자동화': [kr('277810', '레인보우로보틱스'), kr('454910', '두산로보틱스')],
  '플랫폼·소프트웨어': [kr('035420', 'NAVER'), kr('035720', '카카오'), kr('018260', '삼성에스디에스')],
  '미국 기술주': [us('NVDA', 'XNAS', 'NVIDIA'), us('MSFT', 'XNAS', 'Microsoft'), us('AAPL', 'XNAS', 'Apple')],
  // Domestic ETFs are not in the KRX stock service this app reads, so only registered US ETFs are offered.
  'ETF': [us('VOO', 'ARCX', 'Vanguard S&P 500 ETF'), us('SCHD', 'ARCX', 'Schwab U.S. Dividend Equity ETF')],
}

/** Same name after removing spaces and letter case (KRX sometimes spaces names differently). */
export const sameName = (a: string, b: string) => a.replace(/\s+/g, '').toUpperCase() === b.replace(/\s+/g, '').toUpperCase()
