import { isRecord } from '../services/apiFinanceService'
import { usePublicData } from '../services/usePublicData'
import { AdminNav } from './AdminNav'
import { LoadingSkeleton } from './LoadingSkeleton'
import { codeReason } from '../services/insights'

const names: Record<string, string> = {
  krx: 'KRX OPEN API', fx: 'Frankfurter', ecos: '한국은행 ECOS', dart: 'OPEN DART',
  yfinance: 'yfinance',
}
// The server's 'kr-intraday' row is a fixed placeholder; live domestic quotes are the two Toss cards.
// Internal status codes stay in the diagnostic area; the card shows plain Korean.
const statusView: Record<string, { label: string; tone: 'ok' | 'idle' | 'info' | 'warn' | 'bad' }> = {
  'Pending Publication': { label: '공표 대기', tone: 'info' },
  Restored: { label: '이전 기록', tone: 'idle' },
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

type TossStream = { phase: string; subscriptions: number; reconnects: number; lastFrameAt: string | null; lastError: string | null; viewers?: number }
type TossStatus = { stream?: TossStream; enabled: boolean; configured: boolean; auth: string; rest: string; websocket: string; subscriptions: number; lastSuccessAt: string | null
  lastErrorCode: string | null; responseMs: number | null; circuitOpen: boolean; rateLimit: Record<string, { limit: number | null; remaining: number | null }>; features: string[] }
function parseToss(value: unknown): TossStatus {
  if (!isRecord(value) || typeof value.enabled !== 'boolean' || typeof value.auth !== 'string' || typeof value.rest !== 'string') throw new Error('Invalid Toss status')
  return value as unknown as TossStatus
}
const tossLabels: Record<string, string> = { ok: '정상', failed: '실패', unknown: '미확인', 'not-configured': '미설정', disabled: '비활성', error: '오류',
  degraded: '일부 오류', idle: '대기(호출 없음)', 'not-implemented': '미구현', 'not-enabled': '비활성(기본)', connected: '연결됨', connecting: '연결 중', reconnecting: '재연결 중' }
function TossCards({ revision }: { revision: number }) {
  const result = usePublicData('/api/v1/toss/status', revision, parseToss, 10_000)
  if (!result) return <li><LoadingSkeleton message="토스증권 상태를 불러오는 중입니다." shape="rows" /></li>
  const row = result.data
  const tone = !row ? 'idle' : row.rest === 'ok' ? 'ok' : row.rest === 'degraded' ? 'warn' : row.rest === 'error' || row.auth === 'failed' ? 'bad' : 'idle'
  const stream = row?.stream
  // WebSocket state is the live service's own socket (not a smoke test): idle = enabled but nobody is watching, so no socket is open.
  const wsTone = !stream ? 'idle' : stream.phase === 'connected' ? 'ok' : stream.phase === 'connecting' ? 'info' : stream.phase === 'reconnecting' ? 'warn' : stream.lastError ? 'bad' : 'idle'
  const wsLabel = !stream ? '서버 미배포' : stream.phase === 'idle' ? '대기(시청 중인 화면 없음)' : tossLabels[stream.phase] ?? stream.phase
  return <>
    <li><details>
      <summary><span className="provider-name">토스증권 REST (개인용 · 조회 전용)</span>
        <span className="provider-badge" data-tone={tone}>{row ? tossLabels[row.rest] ?? row.rest : '서버 미배포'}</span>
        <dl className="provider-brief"><div><dt>최근 정상 수집</dt><dd>{formatTime(row?.lastSuccessAt)}</dd></div>
          <div><dt>활성화</dt><dd>{row ? (row.enabled ? '켜짐' : '꺼짐') : '—'}</dd></div></dl></summary>
      {row ? <dl className="stock-detail-fields">
        <div><dt>인증</dt><dd>{tossLabels[row.auth] ?? row.auth}</dd></div>
        <div><dt>응답 시간 (ms)</dt><dd>{field(row.responseMs)}</dd></div>
        <div><dt>최근 오류</dt><dd>{field(row.lastErrorCode)}{row.circuitOpen ? ' · 호출 일시 중단' : ''}</dd></div>
        <div><dt>한도 잔여</dt><dd>{Object.entries(row.rateLimit).map(([group, value]) => `${group} ${field(value.remaining)}/${field(value.limit)}`).join(' · ') || '—'}</dd></div>
        <div><dt>제공 기능</dt><dd>{row.features.join(', ')}</dd></div>
      </dl> : <p className="state" role="status">{codeReason(result.errorCode, '이 서버에는 토스증권 모듈이 배포되지 않았습니다 (404).')}</p>}
    </details></li>
    <li><details>
      <summary><span className="provider-name">토스증권 WebSocket (실시간 체결·호가)</span>
        <span className="provider-badge" data-tone={wsTone}>{wsLabel}</span>
        <dl className="provider-brief"><div><dt>마지막 수신</dt><dd>{formatTime(stream?.lastFrameAt)}</dd></div>
          <div><dt>구독 종목</dt><dd>{stream ? stream.subscriptions : '—'}</dd></div></dl></summary>
      {stream ? <dl className="stock-detail-fields">
        <div><dt>재연결 횟수</dt><dd>{field(stream.reconnects)}</dd></div>
        <div><dt>시청 중인 기기</dt><dd>{field(stream.viewers)}</dd></div>
        <div><dt>최근 오류</dt><dd>{field(stream.lastError)}</dd></div>
      </dl> : <p className="state" role="status">WebSocket 상태를 확인할 수 없습니다.</p>}
    </details></li>
  </>
}

export function ProviderHealth({ revision = 0 }: { revision?: number }) {
  const result = usePublicData('/api/v1/admin/providers', revision, parse, 10_000)
  const idle = result?.data?.some(row => row.status === 'Not Yet Collected' || row.status === 'Restored')
  return <section className="panel member-panel" aria-label="데이터 공급자 운영 상태">
    <div className="section-heading"><h2>데이터 공급자 운영 상태</h2></div>
    <AdminNav current="providers" />
    {idle && <p className="notice" role="note">
      '미수집'은 해당 공급자의 수집 기록이 아직 없다는 뜻이며 장애가 아닙니다. '이전 기록'은 API 서버 재시작 전에 남긴
      기록으로, 새 수집이 확인되기 전에는 정상으로 표시하지 않습니다.
    </p>}
    {result?.data ? <ul className="provider-cards"><TossCards revision={revision} />{result.data.map((row, index) => {
      const view = statusView[row.status]
      return <li key={row.provider} style={{ '--i': index } as React.CSSProperties}>
        <details>
          <summary>
            <span className="provider-name">{names[row.provider]}</span>
            <span className="provider-badge" data-tone={view.tone}>{view.label}</span>
            <dl className="provider-brief">
              <div><dt>최근 정상 수집</dt><dd>{formatTime(row.succeededAt)}</dd></div>
              <div><dt>데이터 기준일</dt><dd>{field(row.observationDate)}</dd></div>
              {isRecord(row.endpoints) && <div><dt>수집 대상</dt><dd>{field(row.endpoints.ok)}/{field(row.endpoints.total)} 정상{Array.isArray(row.endpoints.failed) ? ` · ${row.endpoints.failed.length} 실패` : ''}</dd></div>}
            </dl>
          </summary>
          <dl className="stock-detail-fields">
            <div><dt>마지막 시도 (KST)</dt><dd>{formatTime(row.attemptedAt)}</dd></div>
            <div><dt>응답 시간 (ms)</dt><dd>{field(row.responseMs)}</dd></div>
            <div><dt>캐시 사용</dt><dd>{row.usedCache === true ? '사용' : row.usedCache === false ? '미사용' : '—'}</dd></div>
            <div><dt>최근 오류 · HTTP</dt><dd>{field(row.errorCode)} · {field(row.httpStatus)}</dd></div>
            <div><dt>재시도 · 연속 실패</dt><dd>{field(row.retries)} · {field(row.consecutiveFailures)}</dd></div>
            {row.provider === 'krx' && isRecord(row.nameMapping) && <div><dt>종목명 매핑 (캐시 상장목록 일치만 확인 · 신규 수집 성공 아님 · DART 공시기업 매핑과 별개)</dt><dd>{Object.entries(row.nameMapping).map(([market, value]) => isRecord(value) ? `${market} ${field(value.mapped)}/${field(value.total)}` : '').join(' · ')}</dd></div>}
            {isRecord(row.endpoints) && Array.isArray(row.endpoints.failed) && <div><dt>실패한 수집 대상</dt><dd>{row.endpoints.failed.map(item => isRecord(item) ? `${field(item.endpoint)} (${field(item.code)})` : '').join(' · ')}</dd></div>}
            {row.provider === 'yfinance' && Array.isArray(row.laggingSymbols) && <div><dt>지연 종목 (기준일)</dt><dd>{row.laggingSymbols.map(item => isRecord(item) ? `${field(item.symbol)} (${field(item.observationDate)})` : '').join(' · ')}</dd></div>}
            <div><dt>내부 상태 코드</dt><dd>{row.status}</dd></div>
          </dl>
        </details>
      </li>
    })}</ul> : result ? <p className="state" role="alert">공급자 상태를 조회하지 못했습니다.</p>
      : <LoadingSkeleton message="공급자 상태를 불러오는 중입니다." shape="rows" />}
  </section>
}
