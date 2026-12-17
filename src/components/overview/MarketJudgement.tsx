import { useEffect, useState } from 'react'
import { InfoTip } from '../InfoTip'
import { getUsAnalysis } from '../../services/apiFinanceService'
import { krxIndexPoints } from '../../services/benchmarkHistory'
import { isMemberOwner } from '../../services/memberTransport'
import { judgeIndex, type Horizon } from '../../services/marketJudgement'
import { useIndicatorGroup, type GroupId } from '../../services/economicData'
import { groupValue } from '../economy/IndicatorGroups'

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

const environment: readonly [GroupId, string, readonly string[]][] = [
  ['rates', '금리 환경', ['T10Y2Y']],
  ['growth', '경기 흐름', ['A191RL1Q225SBEA', 'PAYEMS']],
  ['prices', '물가 흐름', ['CPILFESL', 'PCEPILFE']],
  ['liquidity', '유동성', ['WALCL', 'RRPONTSYD']],
  ['liquidity', '시장 위험', ['NFCI']],
]

/** The latest published readings by theme, each with its own date and change. No direction is inferred from them. */
function Environment({ revision }: { revision: number }) {
  const groups = { rates: useIndicatorGroup('rates', revision), growth: useIndicatorGroup('growth', revision), prices: useIndicatorGroup('prices', revision), liquidity: useIndicatorGroup('liquidity', revision) }
  const results = Object.values(groups)
  if (results.some(result => !result)) return <p className="side-empty" role="status">경제 지표를 불러오는 중입니다.</p>
  if (results.every(result => !result?.data)) return <p className="side-empty" role="status">경제 지표 상태를 확인하지 못했습니다.</p>
  return <div className="market-judgement-market market-environment">
    <h3>경제 환경 <small>지표 상태 · 방향 판정 아님</small></h3>
    <dl>{environment.map(([group, label, ids]) => {
      const rows = groups[group]?.data?.indicators.filter(row => ids.includes(row.seriesId) && row.value !== null) ?? []
      return <div key={label}><dt>{label}</dt><dd>{rows.length ? rows.map(row => <span key={row.seriesId}>
        {row.name} <b className="num">{groupValue(row, row.value!)}</b>
        <small>{row.observationDate}{row.change !== null && ` · 직전 대비 ${groupValue(row, row.change, true)}`}</small>
      </span>) : '확인된 값 없음'}</dd></div>
    })}</dl>
  </div>
}

/** Loaded only after the reader opens it: the two index histories are not requested by the home screen itself. */
export function MarketJudgement({ revision }: { revision: number }) {
  const [opened, setOpened] = useState(false)
  return <details className="briefing-more market-judgement" onToggle={event => { if (event.currentTarget.open) setOpened(true) }}>
    <summary>시장 판단 요약</summary>
    {opened && <>
      <Market market="KR" /><Market market="US" /><Environment revision={revision} />
      <p className="heatmap-meta">지수 추세만 요약합니다 <InfoTip label="판단 기준">
        <p>종가 &gt; 단기 평균 &gt; 장기 평균이면 상승 우위, 반대면 하락 우위, 그 외는 혼조, 이력이 부족하면 판단 유보입니다. 점수나 확률은 계산하지 않습니다.</p>
        <p>금리·경기·물가·유동성·금융환경은 방향 판정 규칙을 검증하지 않아 최근 공표값과 변화만 표시합니다. 지표마다 발표 시차가 달라 기준일이 다릅니다. 출처: FRED.</p>
      </InfoTip></p>
    </>}
  </details>
}
