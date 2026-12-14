import { categories, signals } from '../../services/screener'
import { Dialog } from '../Dialog'

/** The guide is written from the same definitions the server calculates with. */
export function SignalGuide({ onClose }: { onClose: () => void }) {
  return <Dialog title="신호 스크리너 가이드" variant="document" onClose={onClose}>
    <div className="screen-guide">
      <p>모든 신호는 마지막 확정 일봉 기준이며 1봉은 1거래일입니다. 장중의 미확정 봉은 쓰지 않습니다. 매수·매도 추천이 아닙니다.</p>
      <dl>
        <dt>상태</dt><dd>접근: 기준에 가깝지만 아직 충족 전 · 확인: 최신 확정봉(일회성 신호는 최근 2거래일 안)에서 충족 · 유지: 이어서 충족 · 이탈: 직전까지 충족했으나 지금은 아님. 신호마다 해당되는 상태만 씁니다.</dd>
        <dt>지표 계산</dt><dd>EMA는 첫 구간의 단순평균에서 시작합니다. RSI는 Wilder 평활, 볼린저 밴드는 모표준편차를 씁니다. 국내 일봉은 수정주가가 아니어서, 가격제한폭(30%)을 넘는 단절 이전의 봉은 계산에서 뺍니다.</dd>
        <dt>거래대금</dt><dd>판정 구간 전체에 거래대금이 있으면 그 값을, 없으면 전 구간을 종가 × 거래량으로 추정해 ‘(추정)’으로 표시합니다.</dd>
      </dl>
      {categories.map(category => <section key={category.id}>
        <h3>{category.name}</h3>
        {signals.filter(signal => signal.category === category.id).map(signal => <article key={signal.id}>
          <h4>{signal.name}</h4>
          <p>{signal.summary}</p>
          <dl>
            <dt>계산식</dt><dd>{signal.formula}</dd>
            <dt>적용 기간</dt><dd>{signal.window}</dd>
            <dt>판정 기준</dt><dd>{signal.rule}</dd>
            <dt>핵심 수치</dt><dd>{signal.metric}</dd>
            <dt>유의사항</dt><dd>{signal.caution}</dd>
          </dl>
        </article>)}
      </section>)}
    </div>
  </Dialog>
}
