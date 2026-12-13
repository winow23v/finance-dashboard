const clock = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export type FxBasisInfo = { observationDate?: string | null; collectedAt?: string | null; delayed?: boolean }

/** Which publication a KRW conversion uses: the ECB publication date, when the server read it, and whether that read is late.
 * The two times are separate on purpose: a weekend read keeps Friday's publication date. */
export function FxBasis({ basis }: { basis: FxBasisInfo }) {
  if (!basis.observationDate) return null
  return <>ECB 기준환율 <time dateTime={basis.observationDate}>{basis.observationDate}</time> 공표
    {basis.collectedAt && <> · 조회 <time dateTime={basis.collectedAt}>{clock.format(new Date(basis.collectedAt))}</time> KST</>}
    {basis.delayed && <b className="fx-delayed"> · 갱신 지연(이전 정상값)</b>}</>
}
