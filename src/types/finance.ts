import type { MarketSymbol } from './marketSymbol'
import type { MarketDailyHistory } from './marketDataProvider'

export type Market = 'KR' | 'US' | 'FX'
export type Period = '1D' | '1W' | '1M' | '3M' | '1Y'
interface QuoteFields {
  id: string
  name: string
  symbol: string
  market: Market
  currency: 'KRW' | 'USD'
  price: number
  change: number
  percent: number
  asOf: string
  delayed: boolean
}
export type EquityQuote = QuoteFields & MarketSymbol & { kind: 'stock' | 'etf' }
export type Quote = EquityQuote | (QuoteFields & { kind: 'index' | 'fx' })

export interface Indicator {
  id: string
  name: string
  value: number
  unit: '%'
  observationDate: string
  releaseDate: string
  collectedAt: string
}
export interface SeriesPoint {
  at: string
  value: number
}
export interface FinanceSnapshot {
  source: { label: string; simulated: boolean }
  updatedAt: string
  quotes: Quote[]
  indicators: Indicator[]
  marketStatus: Record<'KR' | 'US', 'open' | 'closed'>
  trendTopics: string[]
}

interface IndexFields {
  id: string
  symbol: string
  name: string
  market: 'KR' | 'US'
}

export type MarketIndex = IndexFields & ({
  status: 'available' | 'stale'
  price: number
  change: number | null
  changePercent: number | null
  reason?: KrxReason | 'rate-limited' | null
  observedAt: string
  tradingDate: string
  collectedAt: string
  source: string
} | {
  status: 'unavailable'
  reason: KrxReason | 'no-observation' | 'rate-limited'
  price: null
  change: null
  changePercent: null
  observedAt: null
  tradingDate: null
  collectedAt: null
  source: null
})

export type KrxMarket = 'KOSPI' | 'KOSDAQ'
// ETF/ETN come from the KRX ETP daily-trade APIs; they are listings, not markets for index/overview statistics.
export type KrxProduct = 'ETF' | 'ETN'
export type KrxListingMarket = KrxMarket | KrxProduct
export interface KrxEtpDetails {
  nav: number | null
  netAssets: number | null
  indicativeValue: number | null
  indicativeValueAmount: number | null
  underlying: { name: string; value: number | null; change: number | null; changePercent: number | null } | null
}
export type KrxReason = 'provider-not-configured' | 'provider-error' | 'not-published' | 'weekend' | 'before-collection'
export interface KrxStatus {
  status: 'available' | 'stale' | 'unavailable'
  reason: KrxReason | null
  collectedAt: string | null
  lastAttemptAt?: string | null
  usingPreviousClose?: boolean
  source: string
}
export type KrxAfterHours = {
  venue: 'KRX' | 'NXT'
  status: 'market-closed' | 'provider-unavailable' | 'calendar-unavailable'
  tradingDate: string
  scheduledCheckAt: string
  connectionCheckedAt: string | null
  eligibility: 'unknown'
  source: null
  price: null
  observedAt: null
  collectedAt: null
}

export interface KrxTradeValues {
  turnover?: number | null
  marketCap?: number | null
  listedShares?: number | null
}

export interface KrxHistoryCoverage {
  requestedSessions: number
  availableSessions: number
  firstDate: string | null
  lastDate: string | null
  contiguous: boolean
  requestedPeriodComplete: boolean
  shortfallReason: 'listed-recently' | 'listing-date-unavailable' | 'no-trade' | 'missing-observation' | 'not-collected' | null
  targetDate: string
  isLatest: boolean
  marketClosed: boolean
  latestStatus: 'current' | 'provider-timeout' | 'cache-write-failed' | 'provider-error' | 'stale' | 'unavailable'
}

export interface KrxStock {
  symbol: string
  name: string
  englishName: string
  market: KrxListingMarket
  product?: KrxProduct
  details?: KrxEtpDetails
  listedOn: string | null
  fullName?: string
  shareClass: string
  quote: {
    price: number
    change: number | null
    changePercent: number | null
    volume: number | null
    tradingDate: string
  } & KrxTradeValues | null
}
export interface KrxStocks {
  market: KrxListingMarket
  listingDate: string | null
  listings: KrxStatus
  trades: KrxStatus & { tradingDate?: string | null }
  afterHours?: KrxAfterHours[]
  items: KrxStock[]
}

export interface KrxAnalysis {
  fullName?: string
  symbol: string
  name: string
  shareClass?: string
  market: KrxListingMarket
  product?: KrxProduct
  details?: KrxEtpDetails
  source: string
  reason: KrxReason | null
  latestDate: string | null
  collectedAt: string | null
  lastAttemptAt?: string | null
  usingPreviousClose?: boolean
  afterHours?: KrxAfterHours[]
  stoppedAt: string | null
  stoppedReason: 'missing-observation' | 'not-collected' | null
  quote: KrxStock['quote']
  coverage?: KrxHistoryCoverage
  identity?: { symbol: string; market: KrxListingMarket; shareClass: string; isin: string | null; tradingDate: string | null }
  history: MarketDailyHistory
}

export interface KrxMarketRow {
  symbol: string
  name: string
  shortName: string
  mapped: boolean
  market: KrxMarket
  price: number
  changePercent: number | null
  volume: number
  turnover?: number | null
  marketCap: number | null
  listedShares?: number | null
}

export interface KrxOverview {
  source: string
  tradingDate: string | null
  collectedAt: string | null
  lastAttemptAt?: string | null
  usingPreviousClose?: boolean
  reason: KrxReason | 'same-date-data-unavailable' | null
  leaders: { advances: KrxMarketRow[]; declines: KrxMarketRow[]; volume: KrxMarketRow[]; turnover?: KrxMarketRow[] } | null
  tiles: KrxMarketRow[]
  marketTiles: Record<KrxMarket, KrxMarketRow[]>
  /** Counted from the same trading day's traded stocks; turnover/volume are null when any row lacked a value. */
  breadth?: Record<KrxMarket, KrxBreadth>
}

export interface KrxBreadth {
  traded: number
  advances: number
  declines: number
  unchanged: number
  unknown: number
  turnover: number | null
  volume: number | null
}

export interface FredIndicator {
  id: string
  frequency?: 'daily' | 'daily-7-day' | 'monthly'
  seriesId: string
  name: string
  value: number | null
  unit: '%' | 'index'
  observationDate: string | null
  releaseDate: null
  collectedAt: string
  source: { name: 'FRED'; agency: string; url: string }
  stale: boolean | null
  comparisonPeriod?: string | null
  previousObservationDate?: string | null
  change?: number | null
  missingReason?: 'CURRENT_MISSING' | 'COMPARISON_MISSING' | null
}

export interface EconomyIndicators {
  source: { label: 'FRED'; simulated: false }
  indicators: FredIndicator[]
}
