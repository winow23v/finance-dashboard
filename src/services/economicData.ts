import { isNumber, isRecord } from './apiFinanceService'
import { createRequestCache } from './requestCache'
import { usePublicData } from './usePublicData'
import type { ScheduleResponse } from './economicSchedule'

export type { ScheduleResponse } from './economicSchedule'

function parseSchedule(value: unknown): ScheduleResponse {
  if (!isRecord(value) || !Array.isArray(value.events) || !Array.isArray(value.sources)
    || !value.events.every(row => isRecord(row) && typeof row.title === 'string' && typeof row.source === 'string'
      && (row.market === 'KR' || row.market === 'US') && typeof row.category === 'string'
      && typeof row.localDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.localDate)
      && (row.at === null || typeof row.at === 'string' && Number.isFinite(Date.parse(row.at))))
    || !value.sources.every(row => isRecord(row) && typeof row.id === 'string' && typeof row.name === 'string' && typeof row.status === 'string')) throw new Error('Invalid calendar response')
  return value as unknown as ScheduleResponse
}
// The server refreshes these every six hours; a screen change inside half an hour asks nobody.
const scheduleCache = createRequestCache<ScheduleResponse>(2, 30 * 60_000)
export const useSchedule = (live: boolean, revision: number) => usePublicData(live ? '/api/v1/economy/calendar' : undefined, revision, parseSchedule, 15_000, true, scheduleCache)

export type YieldRow = { id: '2Y' | '10Y' | '30Y'; value: number | null; date: string | null; previousDate: string | null; changeBp: number | null }
export type Yields = { source: { name: string }; rows: YieldRow[]; collectedAt: string; refreshFailed?: boolean }
function parseYields(value: unknown): Yields {
  if (!isRecord(value) || !isRecord(value.source) || typeof value.collectedAt !== 'string' || !Array.isArray(value.rows)
    || !value.rows.every(row => isRecord(row) && ['2Y', '10Y', '30Y'].includes(String(row.id))
      && (row.value === null || isNumber(row.value)) && (row.changeBp === null || isNumber(row.changeBp)))) throw new Error('Invalid yields response')
  return value as unknown as Yields
}
const yieldsCache = createRequestCache<Yields>(2, 30 * 60_000)
export const useYields = (live: boolean, revision: number) => usePublicData(live ? '/api/v1/economy/treasury-yields' : undefined, revision, parseYields, 15_000, true, yieldsCache)

export type GroupId = 'rates' | 'prices' | 'growth' | 'liquidity'
export type GroupRow = { seriesId: string; name: string; unit: string; value: number | null; observationDate: string | null; change: number | null; previousObservationDate: string | null; url: string }
export type GroupResponse = { group: GroupId; indicators: GroupRow[]; missing: number }
function parseGroup(value: unknown): GroupResponse {
  if (!isRecord(value) || !Array.isArray(value.indicators)
    || !value.indicators.every(row => isRecord(row) && typeof row.seriesId === 'string' && typeof row.name === 'string' && typeof row.unit === 'string'
      && (row.value === null || isNumber(row.value)) && (row.change === null || isNumber(row.change)))) throw new Error('Invalid indicator group')
  return value as unknown as GroupResponse
}
const groupCache = createRequestCache<GroupResponse>(8, 5 * 60_000)
export const useIndicatorGroup = (group: GroupId | undefined, revision: number) => usePublicData(group && '/api/v1/economy/indicators/' + group, revision, parseGroup, 15_000, false, groupCache)
