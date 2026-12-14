import { useState } from 'react'
import { Dialog } from './Dialog'

/**
 * Asked once per account, only while it has no stored answer. Both answers look the same, and closing the dialog is
 * neither: nothing is recorded or collected and it is asked again next time.
 */
export function AnalyticsConsent({ saving, onAnswer }: { saving: boolean; onAnswer: (granted: boolean) => void }) {
  const [closed, setClosed] = useState(false)
  if (closed) return null
  return <Dialog title="서비스 이용 데이터 수집 안내" onClose={() => setClosed(true)}>
    <div className="consent-body">
      <p>서비스의 이용 편의성과 기능 개선을 위해 Google Analytics를 통한 이용 통계 수집에 동의하시겠습니까?</p>
      <dl>
        <div><dt>수집 목적</dt><dd>서비스 이용 현황 파악 및 UI·UX 개선</dd></div>
        <div><dt>수집 항목</dt><dd>페이지 방문, 메뉴 이용, 접속 환경 및 기능 이용 통계</dd></div>
        <div><dt>수집 제외 항목</dt><dd>이름, 이메일, 보유 종목, 거래 내역, 자산 금액 등 개인 금융정보</dd></div>
      </dl>
      <p>동의하지 않아도 서비스를 정상적으로 이용할 수 있으며, 설정에서 언제든 변경할 수 있습니다.</p>
      <p><a href="#privacy">개인정보 처리방침</a></p>
    </div>
    <div className="consent-actions sheet-footer">
      <button type="button" className="button" disabled={saving} onClick={() => onAnswer(false)}>동의하지 않음</button>
      <button type="button" className="button" disabled={saving} onClick={() => onAnswer(true)}>동의</button>
    </div>
  </Dialog>
}
