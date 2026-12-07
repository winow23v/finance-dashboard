import { isRecord } from '../services/apiFinanceService'
import { usePublicData } from '../services/usePublicData'
import { AdminNav } from './AdminNav'
import { LoadingSkeleton } from './LoadingSkeleton'

const names: Record<string, string> = {
  krx: 'KRX OPEN API', fx: 'Frankfurter', ecos: '한국은행 ECOS', dart: 'OPEN DART',
  yfinance: 'yfinance', 'kr-intraday': '국내 장중 시세',
}
// Internal status codes stay in the diagnostic area; the card shows plain Korean.
const statusView: Record<string, { label: string; tone: 'ok' | 'idle' | 'warn' | 'bad' }> = {
  Healthy: { label: '정상', tone: 'ok' },
  'Not Yet Collected': { label: '미수집', tone: 'idle' },
  'Not Configured': { label: '미설정', tone: 'idle' },
  Stale: { label: '지연', tone: 'warn' },
  Degraded: { label: '일부 오류', tone: 'warn' },
  'Rate Limited': { label: '요청 제한', tone: 'bad' },
  Unavailable: { label: '오류', tone: 'bad' },
}
const time = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' })
const formatTime = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? time.format(new Date(value)) : '—'
const field = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? value : '—'

function parse(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.providers)) throw new Error('Invalid provider health')
  return value.providers.filter((row): row is Record<string, unknown> & { provider: string; status: string } =>
    isRecord(row) && typeof row.provider === 'string' && Object.hasOwn(names, row.provider) &&
    typeof row.status === 'string' && Object.hasOwn(statusView, row.status))
}

export function ProviderHealth({ revision = 0 }: { revision?: number }) {
  const result = usePublicData('/api/v1/admin/providers', revision, parse, 10_000)
  const idle = result?.data?.some(row => row.status === 'Not Yet Collected')
  return <section className="panel member-panel" aria-label="데이터 공급자 운영 상태">
    <div className="section-heading"><h2>데이터 공급자 운영 상태</h2></div>
    <AdminNav current="providers" />
    {idle && <p className="notice" role="note">
      '미수집'은 장애가 아니라 이 API 서버가 재시작된 뒤 아직 해당 공급자의 수집 기록이 없다는 뜻일 수 있습니다.
      공급자 상태는 서버 메모리에만 유지되어 재시작하면 초기화되며, 화면에 표시되는 저장된 시세·환율 데이터와는 별개입니다.
      정상 수집이 확인되기 전에는 정상으로 표시하지 않습니다.
    </p>}
    {result?.data ? <ul className="provider-cards">{result.data.map((row, index) => {
      const view = statusView[row.status]
      return <li key={row.provider} style={{ '--i': index } as React.CSSProperties}>
        <details>
          <summary>
            <span className="provider-name">{names[row.provider]}</span>
            <span className="provider-badge" data-tone={view.tone}>{view.label}</span>
            <dl className="provider-brief">
              <div><dt>최근 정상 수집</dt><dd>{formatTime(row.succeededAt)}</dd></div>
              <div><dt>데이터 기준일</dt><dd>{field(row.observationDate)}</dd></div>
            </dl>
          </summary>
          <dl className="stock-detail-fields">
            <div><dt>마지막 시도 (KST)</dt><dd>{formatTime(row.attemptedAt)}</dd></div>
            <div><dt>응답 시간 (ms)</dt><dd>{field(row.responseMs)}</dd></div>
            <div><dt>캐시 사용</dt><dd>{row.usedCache === true ? '사용' : row.usedCache === false ? '미사용' : '—'}</dd></div>
            <div><dt>최근 오류 · HTTP</dt><dd>{field(row.errorCode)} · {field(row.httpStatus)}</dd></div>
            <div><dt>재시도 · 연속 실패</dt><dd>{field(row.retries)} · {field(row.consecutiveFailures)}</dd></div>
            <div><dt>내부 상태 코드</dt><dd>{row.status}</dd></div>
          </dl>
        </details>
      </li>
    })}</ul> : result ? <p className="state" role="alert">공급자 상태를 조회하지 못했습니다.</p>
      : <LoadingSkeleton message="공급자 상태를 불러오는 중입니다." shape="rows" />}
  </section>
}
