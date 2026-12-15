import type { ReactNode } from 'react'
import { isRecord } from '../services/apiFinanceService'
import { usePublicData } from '../services/usePublicData'
import { LoadingSkeleton } from './LoadingSkeleton'
import { codeReason } from '../services/insights'

type Tone = 'ok' | 'idle' | 'info' | 'warn' | 'bad'
const names: Record<string, string> = {
  krx: 'KRX OPEN API', fx: 'Frankfurter', ecos: '한국은행 ECOS', dart: 'OPEN DART', fred: 'FRED', sec: 'SEC EDGAR',
  yfinance: 'yfinance (미국 시장)',
}
// What a normal update looks like for each source, so an older date is read against its own cycle (a monthly indicator
// dated last month is normal) instead of looking like a failure.
const cadence: Record<string, string> = {
  krx: '국내 주식·지수·ETF 일별 확정 종가 · 당일 21:15 확인, 누락분은 다음 날 08:10~16:30 재시도',
  fx: 'ECB 기준환율 · 영업일 1회 공표 · 조회 시 15분 캐시',
  ecos: '기준금리 일별, 물가·실업률 월별 · 조회 시 5분 캐시',
  dart: '공시 수시, 재무 분기 · 조회 시 5분 캐시',
  fred: '지표별 일·월별 · 조회 시 5분 캐시',
  sec: '공시 수시 · 조회 시 10분 캐시',
  yfinance: '미국 주식·지수 일별 확정 종가 · 06·07·08·10시 수집',
}
// The server's 'kr-intraday' row is a fixed placeholder; live domestic quotes are the two Toss rows.
// Internal status codes stay in the diagnostic area; the row shows plain Korean.
const statusView: Record<string, { label: string; tone: Tone }> = {
  Healthy: { label: '정상', tone: 'ok' },
  Restored: { label: '이전 기록', tone: 'idle' },
  'Not Yet Collected': { label: '수집 대기', tone: 'idle' },
  'Pending Publication': { label: '공표 대기', tone: 'info' },
  'Not Configured': { label: '미설정', tone: 'idle' },
  Stale: { label: '이전 데이터', tone: 'warn' },
  Degraded: { label: '일부 오류', tone: 'warn' },
  'Rate Limited': { label: '요청 제한', tone: 'bad' },
  Unavailable: { label: '수집 실패', tone: 'bad' },
}
const time = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const validTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value))
const formatTime = (value: unknown) => validTime(value) ? time.format(new Date(value)) : '—'
const field = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? value : '—'

type Row = Record<string, unknown> & { provider: string; status: string }
function parse(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.providers)) throw new Error('Invalid provider health')
  const rows = value.providers.filter((row): row is Row =>
    isRecord(row) && typeof row.provider === 'string' && Object.hasOwn(names, row.provider) &&
    typeof row.status === 'string' && Object.hasOwn(statusView, row.status))
  return { rows, generatedAt: validTime(value.generatedAt) ? value.generatedAt : null, access: parseAccess(value.access) }
}

// Data-access registry (terms review). Descriptive: it never changes what members see.
type Access = { provider: string; name: string; status: string; exposure: string; officialApi: unknown; dataAccessScope: string
  redistributionAllowed: unknown; caching: string; attribution: string; rateLimit: string; termsRef: string; note: string; mismatch: boolean }
function parseAccess(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.providers)) return null
  const providers = value.providers.filter((row): row is Access => isRecord(row) && typeof row.provider === 'string' && typeof row.name === 'string')
  return { termsCheckedAt: typeof value.termsCheckedAt === 'string' ? value.termsCheckedAt : null, providers }
}
const yesNo = (value: unknown) => value === true ? '허용' : value === false ? '불가' : value === 'non-commercial' ? '비상업만' : '미확인'
const exposureLabel: Record<string, string> = { members: '승인 회원', owner: '소유자만', none: '미사용' }
const statusLabel: Record<string, string> = { active: '사용 중', candidate: '검토 후보', rejected: '사용 안 함' }
function AccessTable({ access }: { access: NonNullable<ReturnType<typeof parseAccess>> }) {
  const flagged = access.providers.filter(row => row.mismatch)
  // Personal dashboard: terms review and unused/candidate rows stay available but collapsed below the live status.
  const active = access.providers.filter(row => row.status === 'active').length
  return <details className="access-review">
    <summary><h3>데이터 이용 권한·약관 <small>사용 중 {active}곳 · 전체 {access.providers.length}곳 · 약관 확인 {access.termsCheckedAt ?? '—'}{flagged.length ? ` · 확인 필요 ${flagged.length}` : ''}</small></h3></summary>
    {!!flagged.length && <p className="notice" role="note">제3자 표시 허용이 명확하지 않은 공급자: {flagged.map(row => row.name).join(', ')}.</p>}
    <div className="table-scroll"><table className="data-table access-table">
      <thead><tr><th scope="col">공급자</th><th scope="col">상태</th><th scope="col">표시 범위</th><th scope="col">공식 API</th>
        <th scope="col">제3자 표시</th><th scope="col">캐시</th><th scope="col">근거</th></tr></thead>
      <tbody>{access.providers.map(row => <tr key={row.provider} data-mismatch={row.mismatch || undefined}>
        <th scope="row">{row.name}</th><td>{statusLabel[row.status] ?? row.status}</td><td>{exposureLabel[row.exposure] ?? row.exposure}</td>
        <td>{row.officialApi === true ? '예' : row.officialApi === false ? '아니오' : '미확인'}</td>
        <td>{yesNo(row.redistributionAllowed)}{row.mismatch ? ' ⚠' : ''}</td><td>{row.caching}</td>
        <td><small>{row.note}{row.attribution && row.attribution !== '—' && row.attribution !== 'not-stated' && row.attribution !== 'unverified' ? ` · 표시: ${row.attribution}` : ''}</small></td></tr>)}</tbody>
    </table></div>
  </details>
}

function nextRefresh(row: Row) {
  const refresh = isRecord(row.refresh) ? row.refresh : {}
  if (validTime(row.retryAfterAt)) return `${formatTime(row.retryAfterAt)} 이후 재요청`
  if (row.status === 'Not Configured') return '—'
  if (refresh.mode === 'on-demand') return validTime(row.nextRefreshAt) ? `${formatTime(row.nextRefreshAt)} 이후 조회 시` : '다음 조회 시'
  // Scheduled: only a time the server derived from the real timetable; none is invented.
  return formatTime(row.nextRefreshAt)
}
// What kind of value the row's date stands for. A successful connection alone never reads as fresh data.
function dataKind(row: Row) {
  if (row.status === 'Not Configured' || row.status === 'Unavailable' || !row.observationDate) return '미제공'
  if (row.status === 'Stale' || row.status === 'Pending Publication') return '지연'
  if (row.status === 'Restored' || row.status === 'Rate Limited' || row.status === 'Degraded') return '캐시'
  const scheduled = row.provider === 'krx' || row.provider === 'yfinance'
  return !scheduled && row.usedCache === true ? '캐시' : '확정'
}

type View = { key: string; name: string; tone: Tone; label: string; observation: ReactNode; attempt?: ReactNode; success: ReactNode
  successLabel?: string; next: ReactNode; cadence: string; reason?: string; details: ReactNode }
function ProviderRow({ view, index }: { view: View; index: number }) {
  return <li style={{ '--i': index } as React.CSSProperties}>
    <details>
      <summary>
        <span className="provider-name">{view.name}<small>{view.cadence}</small></span>
        <span className="provider-badge" data-tone={view.tone}>{view.label}</span>
        <dl className="provider-brief">
          <div><dt>데이터 기준</dt><dd>{view.observation}</dd></div>
          {view.attempt !== undefined && <div><dt>마지막 시도</dt><dd>{view.attempt}</dd></div>}
          <div><dt>{view.successLabel ?? '최근 정상 수집'}</dt><dd>{view.success}</dd></div>
          <div><dt>다음 갱신</dt><dd>{view.next}</dd></div>
          {view.reason && <div><dt>실패 사유</dt><dd>{view.reason}</dd></div>}
        </dl>
      </summary>
      {view.details}
    </details>
  </li>
}

function providerView(row: Row): View {
  const view = statusView[row.status]
  return { key: row.provider, name: names[row.provider], tone: view.tone, label: view.label, cadence: cadence[row.provider] ?? '',
    observation: `${field(row.observationDate)} · ${dataKind(row)}`, attempt: formatTime(row.attemptedAt), success: formatTime(row.succeededAt), next: nextRefresh(row),
    reason: (view.tone === 'bad' || view.tone === 'warn') && typeof row.errorCode === 'string' ? codeReason(row.errorCode, row.errorCode) : undefined,
    details: <dl className="stock-detail-fields">
      <div><dt>응답 시간 (ms)</dt><dd>{field(row.responseMs)}</dd></div>
      <div><dt>캐시 사용</dt><dd>{row.usedCache === true ? '사용' : row.usedCache === false ? '미사용' : '—'}</dd></div>
      <div><dt>최근 오류 · HTTP</dt><dd>{field(row.errorCode)} · {field(row.httpStatus)}</dd></div>
      <div><dt>재시도 · 연속 실패</dt><dd>{field(row.retries)} · {field(row.consecutiveFailures)}</dd></div>
      {validTime(row.retryAfterAt) && <div><dt>Retry-After 만료</dt><dd>{formatTime(row.retryAfterAt)}</dd></div>}
      {isRecord(row.endpoints) && <div><dt>수집 대상</dt><dd>{field(row.endpoints.ok)}/{field(row.endpoints.total)} 정상{Array.isArray(row.endpoints.failed) ? ` · 실패: ${row.endpoints.failed.map(item => isRecord(item) ? `${field(item.endpoint)} (${field(item.code)})` : '').join(', ')}` : ''}</dd></div>}
      {row.provider === 'krx' && isRecord(row.nameMapping) && <div><dt>종목명 매핑 (캐시 상장목록 일치만 확인 · 신규 수집 성공 아님 · DART 공시기업 매핑과 별개)</dt><dd>{Object.entries(row.nameMapping).map(([market, value]) => isRecord(value) ? `${market} ${field(value.mapped)}/${field(value.total)}` : '').join(' · ')}</dd></div>}
      {row.provider === 'yfinance' && Array.isArray(row.laggingSymbols) && <div><dt>지연 종목 (기준일)</dt><dd>{row.laggingSymbols.map(item => isRecord(item) ? `${field(item.symbol)} (${field(item.observationDate)})` : '').join(' · ')}</dd></div>}
      <div><dt>내부 상태 코드</dt><dd>{row.status}</dd></div>
    </dl> }
}

type TossStream = { phase: string; subscriptions: number; reconnects: number; lastFrameAt: string | null; lastError: string | null; viewers?: number }
type TossStatus = { stream?: TossStream; enabled: boolean; configured: boolean; auth: string; rest: string; websocket: string; subscriptions: number; lastSuccessAt: string | null
  lastErrorCode: string | null; responseMs: number | null; circuitOpen: boolean; rateLimit: Record<string, { limit: number | null; remaining: number | null }>; features: string[] }
function parseToss(value: unknown): TossStatus {
  if (!isRecord(value) || typeof value.enabled !== 'boolean' || typeof value.auth !== 'string' || typeof value.rest !== 'string') throw new Error('Invalid Toss status')
  return value as unknown as TossStatus
}
const tossLabels: Record<string, string> = { ok: '정상', failed: '실패', unknown: '미확인', 'not-configured': '미설정', disabled: '비활성', error: '수집 실패',
  degraded: '일부 오류', idle: '대기', 'not-implemented': '미구현', 'not-enabled': '비활성', connected: '연결됨', connecting: '연결 중', reconnecting: '재연결 중' }
function tossViews(result: { data: TossStatus | null; errorCode?: string } | undefined): View[] {
  const row = result?.data
  const stream = row?.stream
  const missing = <p className="state" role="status">{result ? codeReason(result.errorCode, '이 서버에는 토스증권 모듈이 배포되지 않았습니다 (404).') : '토스증권 상태를 불러오는 중입니다.'}</p>
  const loading = !result ? '확인 중' : '서버 미배포'
  return [{
    key: 'toss-rest', name: '토스증권 REST', cadence: '개인용 · 조회 전용 · 화면 표시 중 폴링', observation: '조회 시점 값', successLabel: '최근 API 응답', success: formatTime(row?.lastSuccessAt),
    tone: !row ? 'idle' : row.rest === 'ok' ? 'ok' : row.rest === 'degraded' ? 'warn' : row.rest === 'error' || row.auth === 'failed' ? 'bad' : 'idle',
    label: row ? tossLabels[row.rest] ?? row.rest : loading, next: !row ? '—' : row.circuitOpen ? '호출 일시 중단' : '화면 조회 시',
    details: row ? <dl className="stock-detail-fields">
      <div><dt>활성화 · 인증</dt><dd>{row.enabled ? '켜짐' : '꺼짐'} · {tossLabels[row.auth] ?? row.auth}</dd></div>
      <div><dt>응답 시간 (ms)</dt><dd>{field(row.responseMs)}</dd></div>
      <div><dt>최근 오류</dt><dd>{field(row.lastErrorCode)}{row.circuitOpen ? ' · 호출 일시 중단' : ''}</dd></div>
      <div><dt>한도 잔여</dt><dd>{Object.entries(row.rateLimit).map(([group, value]) => `${group} ${field(value.remaining)}/${field(value.limit)}`).join(' · ') || '—'}</dd></div>
      <div><dt>제공 기능</dt><dd>{row.features.join(', ')}</dd></div>
    </dl> : missing,
  }, {
    // The live service's own socket (not a smoke test): idle = enabled but nobody is watching, so no socket is open.
    key: 'toss-ws', name: '토스증권 WebSocket', cadence: '실시간 체결·호가 · 시청 중인 화면이 있을 때만 연결',
    tone: !stream ? 'idle' : stream.phase === 'connected' ? 'ok' : stream.phase === 'connecting' ? 'info' : stream.phase === 'reconnecting' ? 'warn' : stream.lastError ? 'bad' : 'idle',
    label: !stream ? loading : tossLabels[stream.phase] ?? stream.phase, successLabel: '마지막 수신',
    observation: stream?.phase === 'connected' && stream.subscriptions > 0 ? '실시간 수신 중' : '실시간 미수신', success: formatTime(stream?.lastFrameAt),
    next: !stream ? '—' : stream.phase === 'idle' ? '시청 시작 시 연결' : `구독 ${stream.subscriptions}종목`,
    details: stream ? <dl className="stock-detail-fields">
      <div><dt>구독 종목 · 시청 기기</dt><dd>{field(stream.subscriptions)} · {field(stream.viewers)}</dd></div>
      <div><dt>재연결 횟수</dt><dd>{field(stream.reconnects)}</dd></div>
      <div><dt>최근 오류</dt><dd>{field(stream.lastError)}</dd></div>
    </dl> : row ? <p className="state" role="status">WebSocket 상태를 확인할 수 없습니다.</p> : missing,
  }]
}

const summaryGroups: readonly { tone: Tone[]; label: string }[] = [
  { tone: ['ok'], label: '정상' }, { tone: ['warn', 'info'], label: '주의·대기' }, { tone: ['bad'], label: '실패·제한' }, { tone: ['idle'], label: '기록 없음·미설정' },
]

export function ProviderHealth({ revision = 0 }: { revision?: number }) {
  const result = usePublicData('/api/v1/admin/providers', revision, parse, 10_000)
  const toss = usePublicData('/api/v1/toss/status', revision, parseToss, 10_000)
  const rows = result?.data?.rows
  const views = rows ? [...tossViews(toss), ...rows.map(providerView)] : undefined
  const idle = rows?.some(row => row.status === 'Not Yet Collected' || row.status === 'Restored')
  return <section className="panel member-panel" aria-label="데이터 공급자 운영 상태">
    <div className="section-heading"><h2>데이터 공급자 운영 상태</h2>
      {result?.data?.generatedAt && <small className="provider-generated">조회 {formatTime(result.data.generatedAt)} KST</small>}</div>
    {views ? <>
      <ul className="provider-summary" aria-label="상태 요약">
        {summaryGroups.map(group => <li key={group.label} data-tone={group.tone[0]}>
          <strong>{views.filter(view => group.tone.includes(view.tone)).length}</strong><span>{group.label}</span></li>)}
      </ul>
      {idle && <p className="notice" role="note">
        '수집 대기'는 아직 이 공급자를 조회한 요청이 없다는 뜻이며 장애가 아닙니다. '이전 기록'은 API 서버 재시작 전 기록으로,
        새 수집이 확인되기 전에는 정상으로 표시하지 않습니다. 데이터 기준일은 공급자의 공표 주기(일·월·분기)와 함께 판단하세요.
      </p>}
      <ul className="provider-cards provider-rows">{views.map((view, index) => <ProviderRow key={view.key} view={view} index={index} />)}</ul>
      {result?.data?.access && <AccessTable access={result.data.access} />}
    </> : result ? <p className="state" role="alert">공급자 상태를 조회하지 못했습니다.</p>
      : <LoadingSkeleton message="공급자 상태를 불러오는 중입니다." shape="rows" />}
  </section>
}
