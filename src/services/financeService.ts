import { apiFinanceService } from './apiFinanceService'
import { mockFinanceService } from '../mocks/mockFinance'
import type { FinanceSnapshot, Period, SeriesPoint } from '../types/finance'

export interface FinanceService {
  getSnapshot(): Promise<FinanceSnapshot>
  getPriceHistory(symbolId: string, period: Period): Promise<SeriesPoint[]>
  getKeywordTrend(keyword: string, period: Period): Promise<SeriesPoint[]>
}

// 'sample' serves fixture responses through the same API client (dev/preview only; never set in production workflows).
export const dataMode = import.meta.env.VITE_DATA_MODE === 'api' ? 'api' : import.meta.env.VITE_DATA_MODE === 'sample' ? 'sample' : 'mock'
export const apiBacked = dataMode !== 'mock'
export const financeService: Pick<FinanceService, 'getPriceHistory' | 'getKeywordTrend'> = apiBacked ? apiFinanceService : mockFinanceService
