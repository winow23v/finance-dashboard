export type TossRun = { running: boolean; done: number; total: number; expectedDate: string | null; sources: { toss: number; yahoo: number } | null }

/** What the owner is told about the batch behind the result on screen. */
export function tossRunText(run: TossRun, date: string | null): string {
  if (run.running) return run.total ? `토스 일봉을 순서대로 분석하는 중입니다 (${run.done}/${run.total}종목). 보통 10분 안팎 걸립니다.` : '분석 대상을 준비하는 중입니다.'
  const sources = run.sources ? `일봉 제공처: 토스 ${run.sources.toss}종목${run.sources.yahoo ? ` · 조회 실패로 Yahoo ${run.sources.yahoo}종목` : ''}` : '소유자 전용 · 토스 일봉 기준'
  return date && run.expectedDate && date < run.expectedDate ? `${sources} · ${run.expectedDate} 분석이 아직 없어 이전 결과입니다` : sources
}
