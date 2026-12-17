import { useEffect, useState } from 'react'
import { InfoTip } from '../InfoTip'
import { getUsAnalysis } from '../../services/apiFinanceService'
import { krxIndexPoints } from '../../services/benchmarkHistory'
import { isMemberOwner } from '../../services/memberTransport'
import { judgeIndex, type Horizon } from '../../services/marketJudgement'

type State = { status: 'loading' } | { status: 'withheld'; reason: string } | { status: 'ready'; date: string | null; horizons: Horizon[] }
const tones = { '상승 우위': 'up', '하락 우위': 'down', '혼조': 'flat', '판단 유보': 'none' } as const

function useJudgement(market: 'KR' | 'US') {
  const [state, setState] = useState<State>({ status: 'loading' })
  useEffect(() => {
    let active = true
    const load = async (): Promise<State> => {
      if (market === 'KR') {
        if (!isMemberOwner()) return { status: 'withheld', reason: 'KOSPI 지수 이력은 관리자 계정에만 제공됩니다.' }
        return { status: 'ready', ...judgeIndex(await krxIndexPoints('kospi', 0)) }
      }
      const data = await getUsAnalysis('', AbortSignal.timeout(15_000), false, 'spx')
      if (data.status === 'unavailable') return { status: 'withheld', reason: 'S&P 500 확정 일봉을 확인하지 못했습니다.' }
      // Today's New York bar may still be running: only earlier days are judged.
      const newYorkToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date())
      return { status: 'ready', ...judgeIndex(data.history.bars.filter(bar => bar.tradingDate < newYorkToday).map(bar => ({ at: bar.tradingDate, value: bar.close }))) }
    }
    load().then(value => { if (active) setState(value) }, () => { if (active) setState({ status: 'withheld', reason: '지수 이력 조회에 실패했습니다.' }) })
    return () => { active = false }
  }, [market])
  return state
}

function Market({ market }: { market: 'KR' | 'US' }) {
  const state = useJudgement(market)
  return <div className="market-judgement-market">
    <h3>{market === 'KR' ? '국내 · KOSPI' : '미국 · S&P 500'}{state.status === 'ready' && state.date && <small> {state.date} 기준</small>}</h3>
    {state.status === 'loading' ? <p className="side-empty" role="status">지수 이력을 불러오는 중입니다.</p>
      : state.status === 'withheld' ? <p className="side-empty" role="status">판단 유보 · {state.reason}</p>
        : <dl>{state.horizons.map(item => <div key={item.label}><dt>{item.label}</dt><dd data-tone={tones[item.verdict]}>{item.verdict}</dd></div>)}</dl>}
  </div>
}

/** Loaded only after the reader opens it: the two index histories are not requested by the home screen itself. */
export function MarketJudgement() {
  const [opened, setOpened] = useState(false)
  return <details className="briefing-more market-judgement" onToggle={event => { if (event.currentTarget.open) setOpened(true) }}>
    <summary>시장 판단 요약</summary>
    {opened && <>
      <Market market="KR" /><Market market="US" />
      <p className="heatmap-meta">지수 추세만 요약합니다 <InfoTip label="판단 기준">
        <p>종가 &gt; 단기 평균 &gt; 장기 평균이면 상승 우위, 반대면 하락 우위, 그 외는 혼조, 이력이 부족하면 판단 유보입니다. 점수나 확률은 계산하지 않습니다.</p>
        <p>금리·경기·유동성·변동성은 방향 판정 규칙을 검증하지 않아 이 요약에 포함하지 않습니다. 해당 수치는 경제지표 화면에서 확인할 수 있습니다.</p>
      </InfoTip></p>
    </>}
  </details>
}
