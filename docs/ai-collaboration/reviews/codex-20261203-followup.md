# Codex 후속 구현 및 PR #38 독립 검토 — 2026-12-03

소유: Codex. Claude는 이 파일을 수정하지 않고 별도 `claude-*` 기록으로 검토 결과를 남긴다.
정본 경로는 사용자 결정에 따라 `docs/ai-collaboration/`이다. 미병합 #39의 RULES/STATUS/TASKS/HANDOFF/REVIEW/DECISIONS/PHASE0 문서는 읽기 전용으로 참조했으며 이 브랜치에 복제하거나 수정하지 않았다. 이 파일은 새 작업의 고유 검토 기록이다.

## 범위와 기준

- Codex: CR-02 구현, CR-03 API/UI 연결, 공식 8단계 요구사항 대조, Claude 작성 #38 독립 검토.
- Claude: CR-01/#38 구현과 운영 준비, Codex 변경 독립 정적 검토.
- 작업 시작 로컬 main: `43949e4401e8f186f24fb6a55437add696bd4e2a`, 원격보다 233커밋 뒤이며 기존 미커밋 변경 다수. 소스/미커밋 변경을 수정·삭제·stash·reset하지 않았다.
- 원격 main/Base: `25a30b20be20dab1faeb505402c0ac01482fafe1`.
- #39: `e346801e8f3d83524dbb261a226e5f8761444b4b`, open/draft/미병합.
- #38: 착수 당시 `22fc42ee83b6d8b6a21bf385fc48919bcab71a31`, 개선 후 `96a979fba4dd6e7a70f5aae7b35e5c57bdc7f9d1`을 독립 검토.
- 운영 DB/Migration/수집기/서버 재시작/배포/main 병합/권한 확대 없음. Draft PR의 CI만 실행되며 Pages deploy job은 workflow_dispatch 전용이다.

## 구현 결과

| 작업 | 브랜치 / worktree | 최종 구현 Head | Draft PR |
|---|---|---|---|
| CR-02 | `fix/cr02-corporate-action-quality` / `/tmp/finance-cr02-20261203` | `6899b61cca39bb8c43943607ac9353e7130decad` | [#40](https://github.com/winow23v/finance-dashboard/pull/40) |
| CR-03 | `feat/cr03-fundamental-ratios-ui` / `/tmp/finance-cr03-20261203` | `bf406341cafeab7f3bfc33d88afc485595d92844` | [#41](https://github.com/winow23v/finance-dashboard/pull/41) |

두 브랜치는 같은 Base에서 분리했다. 문서 기록은 별도 `docs/codex-followup-20261203` / `/tmp/finance-codex-handoff-20261203`을 사용한다. 문서 커밋의 Head는 Git/PR 메타데이터를 기준으로 하며 위 구현 Head와 구분한다.

### CR-02 재현과 수정

수정 전 320개 합성 일봉, 마지막 20일 전 5:1 분할: 상승/RSI 94.294856/EMA20 위 → 횡보/RSI 4.623858/EMA20 아래. 기존 관심종목은 불연속 경고 없이 이 결과를 표시했다.

기존 MarketDailyHistory.adjustment 및 ohlcvQuality를 확장했다. 가격 조정 확인·미수정·미확인·기업행위 의심·자료 부족을 구분하고 관심종목/상세/차트에서 같은 품질 판정을 사용한다. 공급자 표기와 검증 완료는 별도다. 거래량의 조정 여부와 검증 상태도 별도로 확인한다.

원인 미확인 불연속은 기업행위로 확정하지 않는다. 확인된 기업행위라도 검증된 조정 데이터가 없으면 지표·추세·지지/저항·위험·시나리오·기간수익률을 N/A로 처리한다. 원본 가격/거래량은 보존하고 공식 근거 없는 자체 보정은 하지 않는다. 거래량 검증은 이동평균·상대 거래량·돌파·피벗 거래량 근거에 같이 적용한다.

정상 KRX ±30% 경계 가격 변동과 가격 갭 없는 주식수 변경은 가격 분석을 유지한다. 가격/주식수의 반대 비율 변화는 의심 근거이며 빈 기업행위 목록이나 일반 조정 라벨이 이를 덮지 못한다. 분할/병합, 배당, 기타 자본변동을 구분한다. 미수정 기업행위가 섞인 주봉은 제외하고 비관측 ex-date는 다음 관측 세션에 연결한다.

공급자 현재 계약은 KRX 미수정/거래량 미수정, 미국 주식·ETF 공급자 표기 total-return/거래량 unknown, 미국 지수 미수정이다. [yfinance 공식 OHLC 조정 구현](https://github.com/ranaroussi/yfinance/blob/main/yfinance/utils.py)을 확인했으나 신규 공식 기업행위 원장이나 거래량 검증 근거를 확보한 것은 아니다.

검증:

- 새 기업행위 회귀 17개와 기존 기술 지표 37개 PASS. 정상 상승/하락, 2:1·5:1·병합·배당·실제 급락·기업행위 미확보·조정 데이터·주봉·화면 상태 일치·미래 정보·캐시 정정·주식수 단독 변화·±30%·빈/모순 근거·거래량 자기 선언 우회 포함.
- 관심종목/API 계약 6개 PASS. KRX/US의 엄격 날짜, 필드 보존, 비정상 근거 거부 포함.
- 최종 소스에서 npm test, npm run typecheck, npm run build, git diff --check PASS.
- [최종 Head CI success](https://github.com/winow23v/finance-dashboard/actions/runs/47098337055).
- Claude가 전체 정적 리뷰에서 제시한 High/Medium을 순차 보완했고 최종 `6899b61` 보완 검토는 C0/H0/M0. 최종 검토는 이전 전체 리뷰와 변경 delta 대조이며 테스트를 독립 재실행한 것은 아니다. 원문은 `/tmp/finance-cr02-claude-final.txt`와 `/tmp/finance-cr02-claude-volume-final.txt`에 보존했다.

제약: 공식 원장 부재로 임계값 이내 불연속을 모두 식별할 수 없다. 원인이 확인되지 않은 큰 미국 가격 갭은 실제 시장 움직임일 수도 있으므로 제한 상태로 표시한다. 현재 공급자에서 거래량 비교 분석은 검증 근거가 없어 N/A다. 모든 재귀 지표가 전체 입력 이력을 쓰므로 오염 이력 전체에 보수적인 제한을 적용한다. 지표별 영향 구간·정식 기업행위 producer·실제 종목/브라우저 검증은 후속 작업이다.

주요 변경: package.json, src/types/marketDataProvider.ts, src/services/{technicalIndicators,technicalAssessment,technicalAnalysis,watchlistAnalysis,apiFinanceService}.ts, src/components/{Watchlist,TechnicalSummary,StockHistoryChart}.tsx, vps-api/{krx-provider,us-market-provider}.mjs, 회귀 및 테스트 전용 fixture.

### CR-03 연결과 제공 범위

종목 상세에서 기존 PER/PBR/ROE/FCF/매출 성장률/영업이익률/부채비율/FCF Margin을 표시한다. 관리자가 영역을 펼칠 때 읽기 전용 GET만 호출한다. 상세 가격에 사용하는 기존 이력 경로에서 최근 확정 종목 거래일을 얻어 asOf로 전달하고 응답 평가일을 대조한다. 기준일이 없으면 평가 요청을 보내지 않는다.

값, 결산일·연간 기준(TTM/분기 미제공), 연결/별도·지배주주 귀속, 계산 기준, 시가총액 기준일, 출처·근거 공시·공표/수집/계산 시각, N/A 사유를 표시한다. 결측을 0으로 바꾸지 않고 실제 0·음수 FCF·큰 정수·작은 음수를 보존한다. stale null은 이전 값을 보여 준다고 표시하지 않는다. CFS/OFS 혼재 가능성이 있는 3개년 trend는 비교 시계열로 연결하지 않는다.

실제 접근 정책:

- 기존 API는 관리자 전용이다. 일반 승인 회원은 403, 비로그인은 401이며 UI는 제한 사유를 표시한다. 승인/RLS/서버 권한을 바꾸지 않았다.
- 수집 샘플은 005930, 373220, 263860, 150900, 001450. 005935는 조회 경로만 허용한다. 샘플 제한을 제거하거나 프런트 목록으로 중복 관리하지 않는다.
- 기존 라우트는 membership/KRX 캐시 및 DART_FINANCIAL_SAMPLE=1 또는 FINANCE_STORAGE_SYNC=1 경로가 구성되어야 한다. 이 설정들을 활성화하지 않았다. 라우트 미등록과 샘플 제외를 구분한다.
- GET은 기존 파일 캐시를 읽어 계산하며 운영 Migration에 의존하지 않는다. DB publication/storage-sync/RPC는 별도 승인 경로다. PER/PBR은 발행사의 전체 주식 coverage가 없으면 N/A다.
- 현재 운영 설정/실제 재무 캐시/coverage/재배포 승인 상태는 UNVERIFIED. UI 연결 완료는 일반 회원 제공이나 운영 적용 완료가 아니다.
- fixture는 테스트에서만 기존 백엔드 엔진을 호출한다. 앱은 fixture를 import하지 않으며 mock 응답을 거부한다. 빌드 JS 9개에서 테스트 데이터 식별자 미포함을 확인했다.

검증:

- 기존 엔진 → parser → React SSR 및 실제 읽기 경로 격리 테스트 9개 PASS. 결측/0/음수/정밀도, 잘못된 단위·종목·출처·미래 공시·mock 거부, 제한 문구, 인증 GET, asOf/응답 날짜, 이력 캐시→평가 순서 포함. SSR은 effect를 실행하지 않으므로 비관리자 effect 차단의 동적 브라우저 검증을 주장하지 않는다. 실제 서버 권한 경계는 기존 backend 테스트와 독립 정적 검토로 확인했다.
- 최종 소스에서 npm test, npm run typecheck, npm run build, git diff --check PASS.
- [최종 Head CI success](https://github.com/winow23v/finance-dashboard/actions/runs/47096116081).
- Claude 최종 `bf40634` 정적 재검토 C0/H0/M0. 테스트 독립 재실행 아님. 원문 `/tmp/finance-cr03-claude-final.txt` 보존.
- design-taste-frontend GATE: ERROR. consistency/layout 실행 exit 2, 렌더된 main/section/h1 및 copy 검사 미완료. SKILL.md의 ERROR 시 재실행 금지 지침에 따라 재실행하지 않았다. SSR과 실제 브라우저/모바일 검증을 구분한다.

잔여 Low: 휴장일 reason이 있는 이력은 캐시되지 않아 추가 조회가 가능하고, 발표 경계에서 가격 패널과 평가 패널의 확정일이 다를 수 있다(각 기준일 표시). 소수 표시는 기존 프로젝트처럼 버림이다. 일부 오류 사유는 일반 문구다. 비관리자 effect 실행을 포함한 실제 브라우저 검증이 필요하다.

주요 변경: src/services/fundamentals.ts, src/components/{StockFundamentals,StockDetail}.tsx, src/App.tsx, src/styles.css, package.json, 테스트/fixture. 백엔드 실행 코드·Migration은 변경하지 않았다.

## 공식 기업 분석 8단계 대조

함수 존재를 사용자 기능 완료로 판정하지 않는다. 아래는 이 작업 종료 시 개발 상태이며 실제 운영 데이터·제공 승인을 보증하지 않는다.

| 공식 질문 | 백엔드 구현 | API 제공 | 사용자 화면 | 실제 데이터 | 운영 적용 | 검증 |
|---|---|---|---|---|---|---|
| 1. 무엇으로 돈을 버는가? | 회사 매핑·공시 | 기존 공시 API | 공시 목록만 | 부문/제품/고객 미확보 | 현재 미확인 | 사업 구조 분석 미검증 |
| 2. 성장은 어디서 오는가? | 연간 성장률·3개년 값 | 관리자·샘플 | 연간 성장률 연결 | 실제 캐시 현재 미확인 | 미배포 | 합성 PASS, 분기/QoQ/YoY/TTM 없음 |
| 3. 투자한 돈이 성과를 내는가? | ROE·영업이익률 | 관리자·샘플 | 두 지표 연결 | 실제 현재 미확인 | 미배포 | 합성 PASS, ROA/ROIC 없음 |
| 4. 이익이 현금으로 들어오는가? | FCF·FCF Margin | 관리자·샘플 | 두 지표 연결 | 원 CF/CAPEX 필요 | 미배포 | 합성 PASS, 현금전환/운전자본 없음 |
| 5. 성장을 감당할 자금이 있는가? | 비금융 부채비율 | 관리자·샘플 | 부채비율 연결 | 업종/계정 확인 필요 | 미배포 | 합성/N/A PASS, 유동성·순차입금 없음 |
| 6. 성과가 주주에게 돌아오는가? | 발행주식 coverage 검증만 | 환원 지표 없음 | 환원/희석 없음 | 배당/자사주/CB 미확보 | 미적용 | 환원 기능 미검증 |
| 7. 현재 주가는 저평가인가, 얼마까지 매수를 검토할 수 있는가? | 연간 PER/PBR | 관리자·샘플/coverage 한정 | 두 지표 연결 | 발행사 시가총액 근거 필요 | 미배포 | 합성 PASS, 적정가·매수가·비교 없음 |
| 8. 포지션 청산 및 수급 충격 진단 기준 | 프런트 가격 위험만 | 실제 수급 없음 | 기존 기술적 위험/CR-02 | 투자자 수급·포지션 미확보 | 현재 미확인 | 가격 회귀 범위만, 실제 청산 미검증 |

## Claude PR #38 독립 검토

검토 대상은 고정 SHA `96a979fba4dd6e7a70f5aae7b35e5c57bdc7f9d1`의 git archive 사본 `/tmp/finance-pr38-codex-review`. Claude 소유 브랜치/파일을 수정하지 않았다. 검토 범위에서 Critical 0/High 0/Medium 1. [GitHub 독립 리뷰](https://github.com/winow23v/finance-dashboard/pull/38#pullrequestreview-6169077613).

### CODEX-PR38-01 · Medium · 사후 검증 실패가 성공 종료로 처리됨

위치: `ops/supabase/phase19-cutover/stage-a-phase18.sh:109-110`, `stage-b-sec.sh:26-27`.

두 스크립트는 `set -uo pipefail`을 사용하고 `Q -f verify-after-*.sql`의 실패를 처리하지 않은 채 이전 migration rc만 검사한다. 새 PG17 합성 fixture에서 실제 cutover 스크립트를 실행하고 사후 검증 psql만 exit 61로 바꾸어 재현했다:

```
forced_psql_exit=61 stage_a_exit=0 history_rows=5
forced_psql_exit=61 stage_b_exit=0 history_rows=6
```

DB 연결/검증 SQL 실패가 exit 0으로 보고되면 다음 승인 판단을 오염시킬 수 있다. 각 Q 실패를 명시적으로 비정상 종료하고 게이트 유지 상태를 출력하며 두 단계의 회귀를 추가하도록 Claude에게 요청했다. 보고 전용 verify SQL의 결과값은 별도 의미 검토가 필요하다. Migration 자체 성공과 사후 검증 성공은 같은 판정이 아니다.

독립 실행 근거:

- 6개 Migration 파일/핀 일치. Phase 18 실제 적용·통합 테스트 대상 SHA256 `1b2e8e9a2d701d7aaf493aadcfa79bc1c34181988115d4bfb7fd558cb157dfa8`.
- CUTOVER-SHA256SUMS / BACKUP-TOOLS-SHA256SUMS, Python AST, shell 구문 PASS.
- capture 15 PASS. 호스트 Offline cutover 26건 중 25 PASS/1 libpq 미설치 SKIP.
- 기존 codex-dev PG17.12 새 합성 클러스터의 security 및 실제 Phase18/SEC integration PASS. 역할/RLS/RPC/원자적 실패/rollback/서버 종료 확인.
- 전체 cutover 109건: 108 PASS, 제 실행 PATH의 npx 누락 1 FAIL. Node 경로를 보완하고 실제 pinned CLI 계약/실제 npm wrapper 정상 경로 2건을 재실행하여 모두 PASS. 첫 전체 실행을 무조건 PASS로 기재하지 않는다.
- 별도 사후 검증 실패 재현 2건은 위 결함을 확인했다. 테스트가 결함 재현을 기대하므로 이 PASS는 제품 안전성 PASS가 아니다.
- [해당 Head Supabase CI success](https://github.com/winow23v/finance-dashboard/actions/runs/47094975050), Pages CI success 확인.

권한·복구 판단:

- #38의 새 RPC GRANT 삭제와 COMMIT 전 effective ACL 검사로 함수 생성 시 API 역할의 자동 노출 경로를 닫는다. Approval D는 별도 승인으로 Phase18+SEC 이력/경계 확인 후 service_role만 허용한다.
- 실제 CLI가 파일 COMMIT 후 별도 이력 트랜잭션을 쓴다는 모델을 독립 확인했다. 이력 없음/스키마 있음은 자동 성공으로 인정하지 않는 것이 타당하다.
- INCONSISTENT 자동 revoke 거부, SEC 이후 제한된 recovery, Stage B 중단 미감독은 runbook의 수동 중단·별도 승인 범위이며 전면 복구 보장이 아니다.
- 기존 outdated 스레드 13개는 미해결이다. 보완 경로와 회귀를 대조했지만 임의 resolve하지 않았다.
- main Phase18 SHA256 `5bc6b42376ac7d0e0675567792cf025d3b7bed5d5f622570dbd7372c9a52317b`는 #38과 여전히 다르다. #38 처리 전 main 파일 운영 적용 금지를 유지한다.
- 비공개 실제 백업 복원을 재실행하지 않았다. 현재 운영 이력/권한, 실제 Supavisor, Vault 전체 복원, 실제 OAuth/JWT는 독립 검증하지 않았다. Vault 전체 복원 FAIL과 OAuth/JWT UNVERIFIED를 승격하지 않는다.

## 미완료 및 다음 작업

1. Claude: CODEX-PR38-01 수정과 실패 회귀 추가 후 새 Head로 Codex 재검토 요청. 기존 미해결 스레드 정리. 운영 승인·실제 상태 확인은 별도.
2. Codex/Claude: #39 병합 후 정본 STATUS/REVIEW/HANDOFF에서 이 고유 기록을 링크. 원래 문서 동시 수정 금지.
3. CR-02: 공식 기업행위·거래량 조정 근거와 지표별 오염 구간 정책 확보. CR-03: 실제 캐시·주식 coverage·이용 승인 확인, 브라우저/모바일 검증, 일반 회원 제공은 별도 승인.
4. 8단계 추가 기능은 데이터 확보와 기간/귀속/업종 계약을 먼저 확정하는 후속 PR로 진행. 현재 계산 엔진 또는 이 표를 기능 완료로 취급하지 않는다.
5. #40/#41과 문서 Draft는 사용자 검토 대기다. main 병합·운영 DB Migration·재시작·배포는 승인 전 금지한다.

## 후속 검토 반영 및 통합 검증 — 2026-12-03

이 절이 현재 상태다. 위 최초 검토의 SHA·테스트·제약은 당시 이력으로 보존하며, `6899b61`의 C0/H0/M0과 전체 이력 N/A 정책을 최신 판정으로 사용하지 않는다.

사용자가 제공한 Claude 전체 보고서 `/home/deck/projects/claude-followup-20261203/REPORT.md`를 먼저 읽고 재현 조건과 코드 위치를 확인했다(SHA256 `08eddadf901496a42d44c4b2fc8131482d54f93149fc666639733f59609f5874`). PR38 본문 초안 `/home/deck/projects/claude-followup-20261203/PR38-BODY-DRAFT.md`도 참조했다(SHA256 `3e1e473f80c1dcff396619e406f018664ad40f84a6f1372dd7cff078b1f56b6a`). 두 Claude 소유 파일은 수정하지 않았다.

### PR #40 Medium 수정

검토 기준 `6899b61cca39bb8c43943607ac9353e7130decad` → 수정 Head **`32bc1b67f1224e0a8c72d0ce5a86738e05c3b784`**. Base는 위와 같은 `25a30b20be20dab1faeb505402c0ac01482fafe1`이다.

| 지적 | 재현 및 원인 | 수정과 남은 경계 |
|---|---|---|
| M1 작은 기업행위 경고 누락 | 1.1배 주식수와 역비율 가격 변동에서 기존 주식수 경고가 새 20% 역비율 조건에 가려져 사라짐. 작은 분할도 동일 경로 | `technicalIndicators.ts:ohlcvQuality`에서 주식수 변경은 모두 날짜와 함께 보존한다. 반대 방향 가격·주식수의 역비율 일치도는 규모에 비례해 검사하며 기업행위 **의심** 경계로만 사용한다. 주식수 단독 변경은 정보 경고이고 가격 분석을 차단하지 않는다. 공식 정보 없이 이벤트 확정·가격 보정 없음 |
| M2 실제 급락의 전체 이력 차단 | 공급자 표기 조정 가격의 미국 -35% 갭이 하나만 있어도 전체 지표와 모든 기간수익률이 N/A | 검증된 조정 데이터 또는 해당 세션을 포괄하는 공식 무행위 근거가 있으면 정상 가격 분석을 유지한다. 원인 미확인은 경고를 유지하고 마지막 경계 이후 연속 구간에서 모든 재귀 seed를 재시작한다. EMA/SMA/RSI/MACD/ATR 등은 각 warmup을 적용하고 경계를 넘는 기간수익률만 N/A. 과거 원인을 실제 급락으로 임의 확정하지 않는다 |
| M3 거래량 N/A 파급 | 거래량 검증 부족 자체를 위험 신호로 집계하고 가격 돌파도 항상 미성립처럼 표시 | 원본 거래량 `volume.reported`, 검증된 비교 거래량, 가격 돌파 `priceBreakout`, `volumeConfirmation`의 미확보/확인/기준 미달을 분리한다. `breakoutPassed`는 기존처럼 가격+검증된 거래량 동반일 때만 true. 부족 근거는 incomplete 설명이며 가격 위험 신호로 세지 않는다 |

M2는 단순 갭 임계값 완화가 아니다. `technicalInputHistory`가 공통 입력 구간을 정하고 상세·관심종목·지지/저항·추세·위험·시나리오·다이버전스가 이를 사용한다. 차트도 경계마다 seed를 재시작하며 경계를 포함하는 주봉은 제외한다. 원본 일봉과 거래량은 바꾸지 않는다. 전체 이력 `signalsAllowed=false`와 제한된 연속 구간 `analysisUsable=true`를 구분하고 화면에 사용 시작일·봉 수를 표시한다. 예: 5:1 분할 뒤 20봉에서는 왜곡된 RSI 4를 사용하지 않으며, 연속 구간 RSI/EMA20만 계산 가능하고 EMA200·장기 추세는 N/A다. SMA365와 EMA200의 warmup은 별개다.

최신 변경 11개 파일: `src/services/{technicalIndicators,technicalAnalysis,watchlistAnalysis,technicalRisk,technicalScenarios}.ts`, `src/components/{TechnicalSummary,TechnicalScenarios}.tsx`, `src/services/{corporateActions,technicalIndicators,watchlistAnalysis}.test.mjs`, `src/services/test-fixtures/corporateActions.mjs`. #41과 공급자/API 접근 정책, 운영 코드는 수정하지 않았다.

검증 결과:

- 고정 `6899b61` 모듈과 수정 모듈의 격리 비교: 1.1배 사례 경고 0/RSI 49.0400 → 경고 1/이후 20봉 RSI 94.9951. 미확인 -35% 사례는 기존 모든 수익률/RSI null → 경계 이후 300봉 RSI 및 경계를 넘지 않는 1/3/6개월 수익률 복원. 일정한 가격의 거래량 부족은 기존 위험 신호 1 → 0. 출력 `/tmp/finance-medium-baseline-20261203/reproduction.json` 보존.
- 기술 지표 37개 + 기업행위 24개 = **61개 PASS**. 10% 무상증자형/소규모 분할, 기존 2:1·5:1·병합·배당, 실제 -35%/+45%, 공식 근거/미확인 원인, 이전 구간 가격을 바꿔도 재시작 지표 불변, 기간별 수익률·개별 warmup, 가격 돌파/거래량 부족/검증된 조정 거래량/기준 미달, 일봉·주봉 포함.
- 관심종목/API 계약·상세 React SSR **7개 PASS**. 작은 기업행위 및 오래된 미국 급락에서 동일 품질 경고와 연속 입력 구간을 확인했다. SSR은 실제 브라우저나 effect 검증이 아니다.
- 단독 #40 전체 테스트/typecheck/build 및 빌드 정적 감사 PASS. 최신 Head [GitHub Pages CI success](https://github.com/winow23v/finance-dashboard/actions/runs/47104529115). CI 이름은 Pages이지만 배포는 실행하지 않았다.
- Claude 보고서의 Low 1(차단 원인 대신 일반 이력 부족 문구가 중복됨)도 실제 입력 구간/제한 사유 표시로 보완했다. Low 2(package.json)는 아래 임시 통합에서만 해결했다.
- **Claude 독립 재검토 요청:** `6899b61..32bc1b6`의 M1~M3 및 관련 회귀를 검토해 달라. 구현·개발자 테스트는 완료했으나 새 Head의 독립 승인·운영 정합성·실제 브라우저는 미완료다. 공식 기업행위 정보가 없고 주식수도 제공되지 않는 작은 불연속을 모두 탐지할 수는 없다.

### PR #39/#42/#40/#41 의존성과 임시 통합

네 PR의 변경 파일을 쌍별 비교한 결과 중복은 **#40 ↔ #41의 package.json 하나**였다. #39는 협업 정본·백업 근거 검증, #42는 이 Codex 기록, #40/#41은 서로 다른 기능 파일이다. #40과 #41 모두 기존 main의 엔진/캐시를 이용하며 #38 운영 Migration을 선행 조건으로 요구하지 않는다. #42는 결과를 설명하는 문서 의존성만 갖는다. #39 병합 전 정본 7개 문서를 고치거나 중복 생성하지 않았다.

별도 `/tmp/finance-integration-provider-20261203`, `audit/integration-provider-20261203`에서 Base → #39(`e346801`) → #42 기존(`4998dd3`) → #40 기존(`6899b61`) → #41(`bf40634`) 순으로 실제 충돌을 재현했다. 해결 커밋 `260715fbb5c21c0040eea0cb9938611ca356563b`는 기술 지표·기업행위·관심종목/API·재무비율 UI 테스트 명령 및 기존 전체 테스트를 모두 보존한다. 이어 #40 수정(`32bc1b6`)을 충돌 없이 반영했다.

**실행 검증 통합 Head: `0a774a15eb47ee0a46accb0f6cb0fe72f6e669a0`**. 이 임시 브랜치는 원격에 push하거나 main에 병합하지 않았다. 개별 PR의 package.json에는 아직 상대 테스트 명령이 없으므로 향후 실제 통합 때 이 union을 그대로 보존해야 한다. 파일 중복 없음이 운영 적용 승인이나 완전한 의미적 독립을 뜻하지는 않는다.

| 실행 검증 | 결과 |
|---|---|
| `npm test` | PASS: Oracle release 격리 stub 회귀, 기존 프런트 9개 파일(61개 기술 지표 포함), 관심종목/API/SSR 7개, 재무비율 연결 9개, API 14개 파일 |
| `npm run typecheck` / `git diff --check` | PASS |
| 기본 `npm run build` / API 모드 build | 모두 PASS. API 모드는 VITE_DATA_MODE=api와 기존 API base URL을 빌드 설정으로만 사용했으며 실서버 호출 검사 없음 |
| `pages-audit.py --dist` | 두 산출물 각 14 files / 0 findings. 브라우저 검증 아님 |
| #39 offline 백업 근거 검증 | 17 PASS. 실제 백업·운영 DB 접근 없음 |
| 기존 OCI monitor unittest | 20 PASS. 운영 서비스 재시작 없음 |

로그는 `/tmp/finance-integration-medium-{tests,typecheck,build,audit,api-build,api-audit,backup-evidence,oci}-20261203.log`에 보존했다. Oracle 테스트 로그의 deployed/rollback 문구는 격리 stub 시나리오의 출력이며 실제 배포 실행 결과가 아니다.

### PR #41 Low 판단 및 GATE ERROR

Head **`bf406341cafeab7f3bfc33d88afc485595d92844`를 유지**했다. Claude 최신 판정은 C0/H0/M0/L2다. Low 1의 9.999 → 9.99는 기존 버림 표시 정책과 동일하고 raw 값은 title에 보존된다. 계산값·저장값을 변경하지 않아 표시 동작을 유지했다. Low 2는 위 package.json 통합에서 재현·해결했으며 #41 브랜치는 변경하지 않았다. 관리자 전용 GET/샘플 제한/일반회원 403/비로그인 401/운영 미활성화 정책을 유지한다.

기존 `.taste-skill/gate.json`과 kit 소스를 정적으로 확인했다. consistency/layout은 exit 2이며 실제 child stderr와 완성 보고서가 남지 않아 당시 예외 원인은 확정할 수 없다. 현재 환경의 CHROME_PATH 미설정과 일반 Chrome/Chromium 실행 파일 부재는 브라우저 기동 실패와 부합한다. `consistency.mjs:findChrome`/`launchChrome`, `assets/layout/check.mjs`에는 해당 실패 경로가 있다. Vite `dist/index.html`은 root만 있는 정상 React shell이며 렌더 결과를 못 얻은 copy 단계가 이 shell을 검사해 main/section/h1 미확인을 기록할 수 있다. 이는 화면 구현 자체가 없다는 증거가 아니다.

[적용 skill](/home/deck/projects/finance-dashboard/.agents/skills/design-taste-frontend/SKILL.md)의 GATE ERROR 지침은 **"put the line in the report and finish; do not rerun"**이다. GATE: ERROR를 유지하고 gate/consistency/layout/shoot 재실행, 브라우저 설치·환경 변경 후 재시도, Playwright/CDP 대체 실행, kit 수정·상태 초기화·waiver는 하지 않았다. typecheck/build/격리 단위·API/React SSR/`--dist` 정적 검사만 수행했다. 이 결과는 실제 브라우저·모바일·effect 확인을 대체하지 않는다.

허용된 수동 검증 절차(작성만 했으며 **실행 미확인**):

1. 사람이 승인된 격리 개발/preview 환경에서 테스트 전용 fixture를 사용한다. fixture를 운영에 게시하거나 실제 관리자 인증정보를 기록하지 않는다. 현재 소스 SHA·브라우저 버전·장치·시각·viewport를 기록한다.
2. 사람의 실제 브라우저에서 320/390/768/1440px, 모바일 가로 화면, 밝은/어두운 테마, 확대·키보드 이동·focus·펼치기/접기·줄바꿈·가로 overflow를 확인하고 화면 근거를 보존한다. 에이전트가 금지된 자동 검사를 대체 실행하는 절차가 아니다.
3. 관리자/일반회원/비로그인/미국 종목별 제한 문구 및 네트워크 GET 여부를 확인한다. 관리자도 열기 전 요청이 없어야 하며 권한 없는 경우 재무비율 GET이 없어야 한다. 401/403/미등록/샘플 제외/오류 상태를 구분한다.
4. 8지표의 실제0/음수/작은 음수/N/A/stale, 결산·평가·수집 시각, CFS/OFS·연간 기준·출처 링크를 확인한다. 휴장일 확정 세션과 재무 평가일 일치를 확인한다. 새로운 운영 API 활성화나 권한 확대는 하지 않는다.
5. 수동 결과는 담당자·범위·증거와 별도로 기록한다. kit GATE PASS로 승격하지 않는다. 금지된 kit 재실행은 별도의 명시적 범위/지침 변경 없이는 수행하지 않는다.

### PR #38 최신 Head 후속 독립 검토

통합 검증 종료 직전 Claude의 새 Head **`aa685d850e346a664b4008330731cc804d7f1509`**를 확인했다. `96a979f..aa685d8`(구현 `d8cc9de`, 작성자 기록 `aa685d8`)의 변경 13개 파일만 대조하고 관련 회귀를 실행했다. 최초 전체 검토를 반복하지 않았다. 별도 `audit/pr38-delta-20261203` / `/tmp/finance-pr38-delta-worktree-20261203`과 같은 SHA의 archive 사본을 사용했으며 Claude 브랜치/스크립트/기록/PR 본문은 수정하지 않았다.

판정: **CODEX-PR38-01 해결 확인. 이번 delta 범위의 추가 Critical/High/Medium 발견 0 / 문서 Low 1.** [최신 Head 독립 COMMENT 리뷰](https://github.com/winow23v/finance-dashboard/pull/38#pullrequestreview-6170217942)를 남겼다. 이는 전체 운영 안전성 승인이나 main CR-01 해결 판정이 아니다.

- `stage-a-phase18.sh:114-117`, `stage-b-sec.sh:38-41`은 공유 `lib-guard.sh:191-205`의 query exit와 PASS sentinel을 모두 요구하고 실패 시 exit 6이다. SQL은 이력/권한/예상 옵션 불일치에 `VERIFY MISMATCH`를 발생시킨다. `*.verify-failed`의 pending/failed가 남으면 Stage A/B와 게이트 재개방을 거부하며 자동 삭제·재시도하지 않는다. Stage B/Approval D는 로컬 기록만 믿지 않고 DB 검증도 다시 실행한다.
- `REVOKE_APPROVED`는 lib에서 0으로 초기화한다. recovery의 별도 `--revoke-exposed` 및 정확한 함수@대상 확인 플래그가 모두 있어야 1이 된다. `recover --apply`만 있으면 읽기 전용 세션이고 Stage A는 예상 밖 노출을 기록·보고 후 exit 3으로 중단한다. INCONSISTENT는 승인 플래그가 있어도 회수하지 않는다. SEC 이후에는 미해결 run이 없거나 손상됐을 때 거부하며, 유효한 미해결 run의 제한적 복구 예외는 남아 있다. 이 예외도 DB 회수에는 별도 승인 플래그가 필요하다.
- fail-closed는 도구 진행과 재개방을 막는 의미다. **예상 밖 이미 노출된 RPC를 승인 없이 자동 폐쇄하지 않으므로 해당 노출은 긴급 보고 후 별도 승인 조치까지 남을 수 있다.** 이를 정상 폐쇄 상태로 보고하지 않는다.
- cutover 및 backup manifest·구문 PASS. 6개 Migration은 이전 검토 Head에서 바뀌지 않았다. `check-apply-files.sh aa685d8`은 exit 0/IDENTICAL, `origin/main`은 exit 1/DIFFERENT(Phase18 `5bc6…` ≠ 검증 `1b2e…`)를 독립 확인했다. 승인된 향후 merge commit 및 실제 작업 파일이 핀과 일치해야 하며 **CR-01은 main 기준 High/미해결 유지**다.

독립 실행 근거:

| 범위 | 결과 |
|---|---|
| 수정 관련 offline/합성 PG17.12 17개 | 17 PASS. 실제 CLI 이력 계약, 사후 query exit 61·sentinel 부재·SQL mismatch·검증 중 강제종료·실패 후 차단·승인 없는 recovery statement log 검증 포함 |
| 스레드 관련 선택 회귀 | 18 PASS + 테스트 함수명 지정 오류 1. 올바른 `_without_echo` 이름으로 해당 1개만 재실행 PASS. 전체 19개 유효 사례를 확인했으며 최초 명령 전체를 PASS로 기재하지 않음 |
| 백업 guard 관련 3개 | 2 PASS + sandbox Unix socket bind 거부 1. 같은 로컬 fixture 1개를 승인된 sandbox 밖에서 재실행 PASS. 새 제품 결함이 아니며 해당 환경 오류를 숨기지 않음 |
| SEC 후 유효 run 예외 독립 probe | 1 PASS. 유효 run과 노출을 주입한 합성 DB에서 일반 recovery는 exit 3/회수 0, 별도 승인 recovery는 exit 3/회수 1. 자동 회수 방지는 확인했고 작성자 문서의 예외 누락은 Low로 남김 |
| 정지된 기존 복원본의 별도 복사본 | 외부 경로 없는 `unshare --net`, Unix socket만 사용, 실제 offline Supabase CLI 3.5.0. 새 승인/Phase18 검증 불일치/SEC 검증 불일치/정상 경로 **4개 시나리오·37개 확인 PASS** |
| 복원 원본 보존 | 1,863개 파일 hash 전후 동일, 정지 상태 유지. 파일 hash 목록 SHA256 `a9897d52d653661f1841831b95d32d3d594fc6ac3c8d839e9c00d434a9725150` |
| 최신 CI | [Supabase security rehearsal success](https://github.com/winow23v/finance-dashboard/actions/runs/47105917058), [Pages CI success](https://github.com/winow23v/finance-dashboard/actions/runs/47105916331) |

로그 `/tmp/finance-pr38-delta-{regression,threads,threads-corrected,capture,capture-corrected,post-sec-exception,restored}-20261203.log` 보존. 추가 스레드 회귀의 process ResourceWarning은 기록하고 해당 PID가 종료 후 남지 않은 것을 확인했다. 복원 영수증은 `/tmp/finance-pr38-delta-restore-<scenario>-20261203.json`이며 모두 `gitHead=aa685d8`, tracked clean, PASS다. 영수증 SHA256: standard `5931791985dd157d91bfa5b18b8afa0c29a8b0f20f36d77ab2a2ff837c6b7200`, unexpected_grant `4c14fc62f1fe31a093c2db4faaa26b306123249077a5417acb244250d9883825`, mismatch_phase18 `206aed507b7770cf6879fefd840bb5a5347ebc55e5414e90cb9b8ca46c15dc28`, mismatch_sec `a642a1a53fd12fdc38170b94c9fdef6475293281f890e18ab344518dac98ee53`.

기존 13개 스레드는 모두 outdated/미해결임을 재확인했으며 임의 resolve하지 않았다. Claude 신규 기록 6절과 원래 댓글을 대조한 개별 근거는 다음과 같다.

| T / comment ID | Codex 근거 확인 (aa685d8) |
|---|---|
| T1 / 4765130860 | normalize-target가 접속 대상 덮어쓰기를 거부하고 실효 libpq와 일치. 관련 2개 테스트 PASS |
| T2 / 4765130879 | 중복/encoded TLS 거부 테스트 PASS. 원래 URL을 무검증 전달하는 경로를 재도입하지 않음 |
| T3 / 4765130887 | 동일 transaction에서 RPC를 닫힌 상태로 생성하는 `1b2e…` 유지. commit 후 TERM/KILL·예상 밖 GRANT·별도 승인 회수 PASS. 자동 회수로 시간 간격을 메우던 방식에서 변경됨 |
| T4 / 4765130899 | capture/sender의 PGSERVICE·host override 거부 2개 PASS. 해당 helper는 delta에서 불변 |
| T5 / 4765130908 | authority/query password를 echo 없이 거부하는 테스트를 정확한 이름으로 재실행 PASS |
| T6 / 4765297701 | 혼합 host를 backup/client 기동 전에 거부하는 테스트 PASS(Unix socket fixture의 sandbox 제약 해제 후) |
| T7 / 4765297708 | pooler login과 backend postgres role 분리 테스트 PASS. 실제 Supavisor 검증을 뜻하지 않음 |
| T8 / 4765530761 | wrapper가 먼저 종료되어도 전체 process tree를 중지하는 테스트 PASS. supervisor 구현은 delta 불변 |
| T9 / 4766448577 | DB 접속 전 escape+SIGTERM 회귀 PASS. 자손 추적 불가를 성공 처리하지 않는 기존 수정 유지 |
| T10 / 4766448588 | 같은 backend의 새 transaction·지연 commit 추적 2개 PASS. PID만으로 일괄 제외하지 않음 |
| T11 / 4766448595 | history 읽기 경계/barrier 중 commit 2개 PASS. 단일 snapshot·재확인 근거와 일치 |
| T12 / 4778881681 | SEC 후 gate close/recovery/재개방·손상 record·StageA 거부 3개 PASS. 정상 grant를 Phase18 이상으로 자동 회수하지 않음 |
| T13 / 4778881686 | 기존 증거 유지·동시 marker 생성 2개 PASS. 다른 run의 proof/log를 삭제하지 않음 |

남은 운영 위험: Vault 포함 전체 복원 FAIL, OAuth/JWT·현재 운영 이력/ACL·실제 Supavisor는 UNVERIFIED다. SEC schema만 commit되고 history가 없을 때 status exit 0은 적용 성공 증거가 아니며 Approval D의 이력 조건을 충족하지 않는다. Stage B 중간 signal의 process 감독은 여전히 미검증이며 이번 안전성 판정을 해당 범위로 확대하지 않는다. PR 본문에는 이전 위험/CI 설명이 남아 Claude의 최신화가 필요하다. 작성자 기록 0.2절의 "SEC 이후에는 플래그가 있어도 회수하지 않는다"는 표현은 위 유효 run 예외를 명시해야 한다(문서 Low). 운영 실행·main에서의 적용은 승인하지 않았다.

### FD-19-001 공급자 계약 조사 — 후속 구현 전 근거

현재 오류 수정과 통합 검증을 우선 완료했으며 아래는 **자료 조사·계획**이다. 신규 공급자 연결·키 발급·실데이터 확보·운영 활성화를 했다는 뜻이 아니다. 기존 `MarketDailyHistory`/`MarketDataApproval`과 각 provider의 캐시·수집기를 확장하고 별도 중복 계약/캐시 엔진을 만들지 않는다.

| 현재 경로 | 확인된 수집·캐시 특성 | 계약에 남길 검증점 |
|---|---|---|
| KRX | 일봉 500개; 예정 수집 16:30/17:30/19:00 KST와 다음날 복구; 로컬 300회/24h budget | 거래일 달력·폐장 확정·무거래/결측 구분, 가격·거래량·주식수 세션 일치, 연속 coverage와 요청기간 전체 충족 구분 |
| 미국 가격 | 원본/조정 동일 세션과 거래량 비교, 이력 550봉, 다음 세션 마감+20분 freshness, 최근 10세션 재조회 | raw/adjusted의 upstream 근거, 배당/분할 적용 범위, 거래량 조정 기준은 별도. 두 가격 응답의 거래량 같음만으로 조정 여부를 인증하지 않음 |
| 프런트/서버 | 이력 캐시 20개/60초·회원 epoch+symbol 키; 서버 snapshot 30초/history 5분 | TTL과 시장 freshness를 구분하고 정정 시 digest/공식 버전/조정 근거를 함께 무효화. 무기한 stale fallback 금지 |
| DART | 기존 요청 간격 1초·로컬 일일 budget 2000, 재무 샘플 TTL 24h, 수집 budget 100/24h | 접수번호·원문 hash·정정공시·회계 범위·계정 정의·연간/분기/YTD 구분. 로컬 budget을 공식 일률 한도로 오인하지 않음 |
| ECOS/FRED | 기존 캐시/큐/timeout/budget 재사용; 통계 관측일과 발표일은 별개 | ECOS 발표일 미확보는 null 유지; FRED 최신 수정치와 과거 알려진 vintage를 구분. [FRED 실시간 구간/vintage 계약](https://fred.stlouisfed.org/docs/api/fred/series_observations.html) 활용 가능성 확인 |

추가 계약 항목은 기존 envelope 안에 종목/거래소/MIC/주식종류·통화·단위·시간대, 관측/거래/발표/수집/검증 시각, 달력·완결·revision, quote와 adjusted bar의 기준, 기업행위 event ID·종류·효력일·변경/취소·coverage·근거를 구분하는 방식으로 설계한다. 기업행위 목록 미확보를 "해당 기간 기업행위 없음"으로 치환하지 않는다. 재배포/publicDisplay/publicDerivedIndicators/cache 승인은 공급자·상품·용도마다 근거와 유효기간이 필요하며 응답 bool이나 오픈소스 라이선스만으로 검증 완료 처리하지 않는다.

계약 회귀 후보: 같은 timestamp의 가격/공시 정정, 휴장/DST/단축장·미완결 세션, 분할·배당·거래량 기준 혼재, 발표 이후 수정 재무의 과거 as-of, 부재/제한/장애/만료 사유, timeout·429·retry 상한·동시 요청 합치기, 권한·상품별 사용 범위. 누락을 0이나 운영 fixture로 채우지 않는다.

### 공식 기업행위 및 가격·거래량 조정 근거 확보 가능성

| 공식 자료 | 확보 가능한 근거 | 미확보·주의 사항 |
|---|---|---|
| [KRX OPEN API 서비스 목록](https://openapi.krx.co.kr/contents/OPP/INFO/service/OPPINFO004.cmd) | 일별 거래/종목 기본 자료와 기존 피드 계약 점검 출발점 | 공개 목록에서 완전한 기업행위·조정계수 원장은 확인하지 못함. [데이터 수신 안내](https://openapi.krx.co.kr/contents/OPP/DATA/OPPDATA003.jsp)에 따른 재분배·개발/영리 용도 계약 확인 필요 |
| [금융위원회·예탁결제원 주식권리일정](https://www.data.go.kr/data/15059609/openapi.do) | 증자·배당·주식 권리 일정. 공식 service base `https://apis.data.go.kr/1160100/GetStocRighScheService_V2` | 일배치/다음 영업일 13시 이후 반영 안내. 신규 승인 키와 종목 식별·취소/정정·분할/병합 coverage 검증 필요. 공공누리 제2유형/상업 이용 시 예탁결제원 별도 계약 조건을 확인해야 함. 일정만으로 확정 효력일·가격/거래량 조정계수 인증 불가 |
| [OpenDART 주요사항 보고서](https://opendart.fss.or.kr/guide/main.do?apiGrpCd=DS005), [증자 결정 상세](https://opendart.fss.or.kr/guide/detail.do?apiGrpCd=DS005&apiId=2020025) | 유·무상증자/감자/합병 등 결정 공시의 주식수·일정·공시 근거. 전자 원문과 정정 이력 대조 가능 | 발표·예정일과 실제 권리락/시행일은 다름. 회사분할은 주식 액면분할과 다름. 범용 분할/병합 일별 producer는 아직 없음. [정기보고서 주식/배당 정보](https://opendart.fss.or.kr/guide/main.do?apiGrpCd=DS002)는 시점 스냅샷이며 완전한 이벤트 원장이 아님 |
| [Nasdaq Daily List](https://classic.nasdaqtrader.com/Trader.aspx?id=DailyListPD), [공식 파일 명세](https://www.nasdaqtrader.com/content/technicalsupport/specifications/dataproducts/dlcompletespec.pdf) | Nasdaq 상장 종목의 분할/현금·주식 배당·효력일·정정 정보, 유료 구독/역사 자료 | NYSE 전체를 포괄하지 않음. 계약/전송 승인·식별자 라이선스 필요. 구독·구매하지 않았고 상업적 재배포 권리 미확보 |
| [NYSE Corporate Actions](https://www.nyse.com/market-data/corporate-actions), [공식 명세](https://www.nyse.com/publicdocs/NYSE_Group_Corporate_Actions_Client_Specification.pdf) | NYSE 계열 기업행위 원장 후보 | 별도 상품/계약·coverage·correction 처리 검증 필요. 신규 연결 없음 |
| [yfinance auto_adjust 공식 코드](https://github.com/ranaroussi/yfinance/blob/main/yfinance/utils.py), [프로젝트 데이터 이용 안내](https://github.com/ranaroussi/yfinance/blob/main/README.md) | Adj Close/Close 비율로 O/H/L을 조정하는 구현과 함수가 volume을 별도 조정하지 않는 점 | upstream Yahoo 거래량이 원시/분할 조정인지 증명하지 않음. library 라이선스는 데이터 재배포 승인과 다름. 공급자 표기를 exchange verified로 승격하지 않음 |

따라서 10% 무상증자 같은 작은 불연속에 대해서는 우선 주식수 반대 변동 경고를 유지하고, 후속 producer가 공식 이벤트/정정/효력일과 피드의 조정계수·원본 검증을 확보한 뒤에만 확인 상태를 부여한다. 분할계수로 가격은 역비율·거래량은 정비율 변환될 수 있지만 이는 정의/검산 기준이며 현재 운영 데이터를 임의 변환하는 지시가 아니다. 배당의 total-return 가격 조정은 거래량 조정의 근거가 아니다.

### 기업 분석 8단계 확장: 기존 엔진 재사용 계산·원천 계정

현재 `vps-api/dart-accounts-provider.mjs`는 표준 account_id 우선, 엄격 alias·단위/중복/기간/귀속 검증과 decimal 문자열을 사용한다. [OpenDART 전체 재무제표](https://opendart.fss.or.kr/guide/detail.do?apiGrpCd=DS003&apiId=2019020)의 CFS/OFS, 당분기/누적 `thstrm_amount`/`thstrm_add_amount`, 결산일을 보존해야 한다. [계정 taxonomy](https://opendart.fss.or.kr/guide/detail.do?apiGrpCd=DS003&apiId=2020001)의 적용일도 검증 대상이다. 아래 A는 현 원천을 재사용한 계산 확장 후보이고 API/UI/운영 구현 완료가 아니다. B는 신규 계정/자료 검증부터 필요하다.

| 단계 | A: 기존 계정으로 확장 후보 | B: 추가 원천 또는 검증 |
|---|---|---|
| 1 무엇으로 돈을 버는가 | 기존 회사/공시 근거 연결 | 부문·제품·고객·지역별 매출/이익은 주석/차원별 원문 필요. scalar Revenue만으로 사업 구조 완료 불가 |
| 2 성장 | 영업이익·순이익 연간 성장률 = (당기/비교기−1)×100. 기존 Revenue, `dart_OperatingIncomeLoss`, `ifrs-full_ProfitLoss` 재사용 | 비교기 양수·같은 길이/범위일 때만 비율 비교. 적자 전환/흑자 전환 별도 상태. 분기/TTM은 누적→독립 분기와 정정공시 계약 필요 |
| 3 자본 성과 | 총순이익률 = ProfitLoss/Revenue×100. 기존 ROE의 귀속/평균 자본 검증 재사용 | ROA = 순이익/평균 자산; opening Assets의 날짜 검증 추가. ROIC = NOPAT/평균 투하자본; 세금·차입·리스·초과현금·영업부채 정의 미확정. ROE로 대체하지 않음 |
| 4 현금 | OCF margin = `CashFlowsFromUsedInOperatingActivities`/Revenue×100, 현금전환 = OCF/순이익(양수 분모), CAPEX = 기존 PPE+무형자산 취득 현금유출, CAPEX/매출·OCF/CAPEX | CAPEX 실제0/결측·중복·부호 구분. 운전자본 변동은 새 CF/BS 항목 및 비현금/인수 효과 조정 필요 |
| 5 자금 | 자기자본비율 = Equity/Assets×100, 자산/자본 배율. 같은 BS 기준일 사용 | 유동비율 = CurrentAssets/CurrentLiabilities, 순차입금 = 이자부 차입(+명시 리스)−현금/적격 금융자산, 이자보상 = EBIT/실제 이자비용. 신규 계정 매핑 필요; 총부채≠이자부 차입, financeCosts≠이자비용. 금융업 제한 별도 |
| 6 주주 환원 | 현 발행주식 coverage 계약 재사용 | 배당성향/배당수익률/자사주 매입·소각/희석은 DS002·원문/CF·공식 이벤트와 실제 이행 확인 필요. 보통주 EPS는 가중평균 주식수·우선주 조정, 발행주식수 단순 대체 금지 |
| 7 가격 | PSR = 검증된 발행사 전체 시가총액/연간 Revenue, 이익수익률 = 지배주주 연간 순이익/동일 시가총액×100, FCF yield = FCF/동일 시가총액×100 | 기존 PER/PBR과 같은 주식 종류 coverage·통화·거래일·비금융 제한 적용. BPS는 보통주 자본/자사주 제외 주식수 확인. 적정가/매수 한도는 별도 가정·검증 없이 생성하지 않음 |
| 8 청산/수급 충격 | #40의 가격 기반 위험·제한 상태 활용 | 실제 투자자별 수급/포지션/유동성 원천 없음. 거래량 proxy를 확인된 자금 흐름이나 강제 청산 신호로 표시하지 않음 |

`src/services/fundamentals.ts`의 v1 parser는 정확히 기존 8개 지표를 검증한다. 후속 지표를 v1 응답에 그대로 추가하지 않고 기존 decimal/선택/근거 엔진을 재사용해 버전·호환 계약부터 정한다. [SEC Company Facts/Concepts](https://www.sec.gov/search-filings/edgar-application-programming-interfaces)는 미국 원천 후보이나 연결/segment/custom-tag·기간 검증이 필요하고 현재 수집/사용자 기능은 없다. [FRED 이용 조건](https://fred.stlouisfed.org/docs/api/terms_of_use.html)은 원시 출처별 권리를 확인해야 하며 ECOS 상세 이용 승인도 미확인이다.

### 후속 작업과 완료 경계

1. Claude: PR #40 `32bc1b6` 독립 delta 리뷰. PR #38 `aa685d8`의 Codex 후속 검토와 13개 근거 대조를 확인하고 PR 본문을 최신화한다. 운영 위험 수용/병합·적용 승인은 사용자 별도 결정이다.
2. Codex: #40 새 리뷰 결과가 오면 해당 범위 보완. #38을 다시 변경하면 새 delta와 관련 회귀만 검토한다.
3. 통합 담당: 실제 병합 승인이 있을 때 package.json의 모든 테스트 명령 보존. 이번 임시 통합을 main 병합으로 취급하지 않음.
4. 사람의 브라우저/모바일 검증, 실제 운영 설정/캐시/재배포/기업행위·거래량 검증 자료는 미확보 상태 유지.
5. FD-19-001 및 8단계 확장은 위 계약/원천 검증을 선행하는 후속 PR로 분리. 기존 사용자 미커밋 파일·Claude 파일·#39 정본은 보존하며 운영 DB 쓰기/Migration/main 병합/배포/서버 재시작 금지 유지.

## 사용자 직접 병합·배포 준비

사용자 지시에 따라 신규 기능 개발과 FD-19-001/8단계 확장은 일시 중지한다. 기존 결과와 PR을 유지하고 아래 병합·배포·운영 명령은 **사용자가 직접 실행**한다. Codex는 실행하지 않았다.

### 병합 순서와 현재 상태

원격 fetch 후 main은 `25a30b20be20dab1faeb505402c0ac01482fafe1`로 기존 검증 Base와 같다. 네 PR 모두 open/Draft, 현재 main과 충돌 없음(`mergeable=true`), 해당 Head CI success, 미해결 인라인 스레드 0개다. GitHub의 충돌 없음과 독립 검토 완료를 구분한다.

| 순서 | PR / 고정 Head | 사용자 병합 판단 |
|---|---|---|
| 1 | [#39](https://github.com/winow23v/finance-dashboard/pull/39) / `e346801e8f3d83524dbb261a226e5f8761444b4b` | 기존 독립 검토·CI 통과. Ready for review 전환 후 저장소 요구조건을 확인해 병합 가능 |
| 2 | [#42](https://github.com/winow23v/finance-dashboard/pull/42) / 기존 `05bd783c5f58834f7892f59ed9e3426cc49e0218` 이후 이 안내 추가 | 문서 전용. 최신 문서 Head CI 통과 후 병합 가능. 문서 Head는 PR에서 확인 |
| 3 | [#40](https://github.com/winow23v/finance-dashboard/pull/40) / `0e9df8259b25bf4e3f52c7bb47575466a3359add` | Claude가 `32bc1b6`의 M1~M3 해결 및 새 M4를 보고함. M4는 아래 판단에 따라 수정했고 관련 35개/typecheck 통과. 새 Head CI·작은 수정 diff 확인 후 사용자 병합 판단. 새 Head의 독립 승인으로 승격하지 않음 |
| 4 | [#41](https://github.com/winow23v/finance-dashboard/pull/41) / `bf406341cafeab7f3bfc33d88afc485595d92844` | 기존 기능 검토 통과. #40 병합 후 아래 package.json 해결을 실제 PR 브랜치에 반영하고 새 Head CI 확인 후 병합 |

사용자는 각 PR에서 Ready for review → Checks/Files changed 확인 → Merge 순으로 진행한다. 병합 방식은 저장소 허용 정책을 따른다. #40이 준비되지 않았으면 #39/#42까지만 진행한다. main 병합 후 생기는 새 SHA·CI 결과를 다음 단계 전에 확인한다. PR #38과 운영 DB cutover는 이번 네 PR의 선행 작업이 아니다.

### #41 package.json 충돌 해결 준비

기존 실행 검증 통합 Head `0a774a15eb47ee0a46accb0f6cb0fe72f6e669a0`의 해결본을 재사용했다. 문서를 반영한 당시 임시 Head `cd01831b90998e7bcf1838cde5ed7eb75bbe2393`과의 차이는 이 기록 파일뿐이었다. 이후 #40의 M4 관련 3개 파일 수정은 아래 별도 검증이며 최신 기능 코드를 이 과거 통합 Head와 byte 동일하다고 주장하지 않는다. package.json/lockfile/workflow는 M4에서 바뀌지 않아 준비한 테스트 명령 union과 patch는 그대로 유효하다.

검토 대상 #40/#41 브랜치는 변경하지 않았다. `/tmp/finance-pr41-package-union-20261203.patch`를 준비했으며 clean #41 package.json에 `git apply --check`와 실제 격리 적용 후 기존 통합본과 byte 일치를 확인했다. patch SHA256 `3aa65ddf67ba2f1c234811742a16edab9e954a40fcbbaf3fa0e4e719fccacaaa`, 해결 package.json SHA256 `076f3dc9bc64238d38f0ad5eccecfbeb0f2df80017cf4bc9daba1c8647b36489`.

#40 main 병합 후 사용자가 #41에 main을 반영할 때, **package.json의 scripts.test만 충돌하는 것이 여전히 맞는지** 확인한다. GitHub Resolve conflicts 편집기에서 아래 한 줄을 사용하고 나머지 JSON을 보존한다. 충돌 표시를 모두 제거해 Mark as resolved → Commit merge를 수행한다. 다른 필드/파일도 충돌하거나 위 고정 Head가 바뀌었으면 기존 patch를 그대로 덮어쓰지 말고 차이를 검토한다. 로컬 patch는 clean 기존 #41 파일용이며 충돌 표시가 들어간 파일에 직접 적용하는 용도가 아니다.

```json
"test": "bash .github/scripts/oracle-release.test.sh && node --test ops/health/probe.test.mjs src/services/requestCache.test.mjs src/services/ecosRefresh.test.mjs src/services/technicalIndicators.test.mjs src/services/corporateActions.test.mjs src/services/marketHeatmap.test.mjs src/services/formatWon.test.mjs src/services/financialNumbers.test.mjs src/services/marketEntryPolicy.test.mjs && node --test --test-isolation=none src/services/watchlistAnalysis.test.mjs && node --test --test-isolation=none src/services/fundamentals.test.mjs && npm --prefix vps-api test"
```

이후 #41 새 Head의 CI가 위 명령의 두 기능 회귀를 모두 실행했는지 확인한다. 최종 main push CI에서도 test/typecheck/API 모드 build 성공을 확인한다. 새 실행 코드 변경이 없으면 앞선 회귀를 수동으로 반복할 필요는 없다. 원래 dirty 로컬 main에서 pull/checkout/reset하지 않고 GitHub UI 또는 별도 clean worktree를 사용한다.

### 배포 대상 SHA 확정

네 PR의 사용자 병합을 마친 **최종 main 전체 40자리 SHA**를 사용한다. 위 PR Head나 미병합 임시 통합 SHA는 배포 대상이 아니다. GitHub main 최신 커밋 화면에서 확인하거나 사용자가 다음 읽기 명령을 실행한다.

```sh
gh api repos/winow23v/finance-dashboard/commits/main --jq .sha
```

출력값을 `RELEASE_SHA`로 기록하고 main push CI 성공, 정상 운영 Pages/API의 이전 SHA와 Actions run ID, 기존 배포 설정을 함께 남긴다. 두 workflow의 `expected_sha`에 같은 값을 넣는다. 실행 Summary/`headSha`가 기록값과 일치해야 한다. 실행 전 main이 전진해 expected_sha 검사에서 실패하면 새 후보를 검토하며 값을 자동으로 바꾸어 재시도하지 않는다.

### Oracle API 배포 필요 여부

- #39/#42는 문서·검증 도구이므로 API 배포가 필요 없다. #41은 프런트 연결이며 기존 재무비율 GET을 사용한다.
- **#40의 전체 응답 계약 반영에는 Oracle API 갱신이 필요하다.** 변경은 `krx-provider.mjs`의 volumeAdjustment=unadjusted, `us-market-provider.mjs`의 adjustmentVerification=provider-declared 및 volumeAdjustment=unknown이다. 현재 운영 파일에 이미 같은 변경이 있는지는 미확인이다. 운영에 해당 파일이 이미 일치한다는 근거가 있으면 불필요한 재배포를 생략할 수 있다. 필드가 없는 기존 응답도 프런트가 보수적으로 처리하지만 API 계약 반영 완료로 보지는 않는다.
- 새 재무비율 API 활성화·DART_FINANCIAL_SAMPLE/FINANCE_STORAGE_SYNC 변경·권한 확대·수집기 재설치·DB Migration은 이 배포의 작업이 아니다. 기존 관리자/샘플 제한을 유지한다. 운영 캐시/라우트가 없으면 그 사유가 표시되는 것이 예상 동작이다.

API 갱신이 필요한 경우 사용자는 Actions → **Oracle VPS API** → Run workflow → main → `mode=validate`, `expected_sha=RELEASE_SHA`로 먼저 확인한다. 이 단계는 임시 후보 파일과 의존성을 준비하나 현재 서비스는 재시작하지 않는다. 실패한 DART cache/SSH/권한 조건은 원인을 확인하고 중단하며 guard를 우회하지 않는다. 이어 사용자가 서비스 중단 가능 시점에 같은 SHA로 `mode=deploy`를 실행한다. deploy는 기존 receiver를 통해 서비스 stop/start를 수행한다. 운영 receiver가 `dart-cache-v1` 프로토콜을 지원하고 oracle-production의 SSH secrets/host key가 설정되어 있어야 한다. `redeploy`는 강제 재시작이므로 일반 배포나 롤백 대신 선택하지 않는다.

배포 성공 시 run SHA, `/health` 200, 배포 로그, 읽기 응답의 위 조정 메타데이터를 확인한다. 이 workflow가 만드는 collector artifact는 자동 설치/활성화되지 않으며 이번 API 필드 변경 때문에 collector를 교체할 필요는 없다. 운영 설치 버전은 이번에 조회하지 않았다.

### GitHub Pages 배포 절차

사용자는 API 배포가 필요한 경우 API 확인을 끝낸 뒤, GitHub Actions → **GitHub Pages** → Run workflow → branch **main** → `expected_sha`에 RELEASE_SHA → Run workflow를 실행한다. 필요한 github-pages environment 승인은 사용자가 처리한다. settings의 Pages source는 GitHub Actions이고 기존 `VITE_SUPABASE_URL`/`VITE_SUPABASE_PUBLISHABLE_KEY` repository variables가 올바르게 설정되어 있어야 한다. 비밀 service-role 키를 프런트에 넣지 않는다.

현재 workflow는 VITE_DATA_MODE=api, 기존 Oracle base URL로 테스트/typecheck/build 후 artifact를 게시한다. **main 병합의 push 실행은 build만 수행하고 deploy는 건너뛴다.** 수동 run의 build와 deploy 모두 success인지 확인하고 deploy가 출력한 `page_url`을 연다. PR의 CI success를 실제 배포 성공으로 간주하지 않는다. 동작은 [현재 workflow](https://github.com/winow23v/finance-dashboard/blob/25a30b20be20dab1faeb505402c0ac01482fafe1/.github/workflows/pages.yml)와 [GitHub Pages 공식 안내](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)를 기준으로 한다.

### 사람이 수행할 브라우저·모바일 및 정상 동작 확인

에이전트의 kit GATE: ERROR는 유지하고 재실행·우회하지 않는다. 앞서 작성한 수동 절차를 사용자가 승인된 preview 또는 배포 URL에서 수행한다. 운영에 합성 fixture를 넣거나 인증 허용 origin을 임의로 늘리지 않는다. 현재 실제 브라우저·모바일은 **미확인**이다.

1. 데스크톱 브라우저와 실제 휴대폰에서 320/390/768/1440px 대응, 모바일 가로, 테마, 확대·키보드 focus, 상세 펼치기, 가로 넘침을 확인한다. 장치/브라우저 버전·시각·URL·SHA·결과를 기록한다.
2. 기존 로그인/승인 회원의 가격·이력·관심종목이 로드되고 기준 거래일·stale 상태가 맞는지 확인한다. 같은 종목·같은 이력에서 관심종목과 상세의 품질 경고가 일치해야 한다. 실제 기업행위가 있는 자료에서는 경계 이후 입력 시작일과 warmup N/A를 확인한다. 가격 돌파를 거래량 확인 완료로 표시하지 않아야 한다.
3. 관리자는 재무 영역을 열 때만 기존 GET이 나가고 8지표/결산·평가·수집일/출처/계산 기준 또는 구체적 N/A 사유가 나오는지 확인한다. 실제0·음수와 결측을 구분하고 휴장일 평가 기준은 최근 확정 세션이어야 한다. 일반회원/게스트/미국 종목은 제한 사유가 맞고 재무비율 GET을 보내지 않아야 한다.
4. API `/health` 200 및 기존 읽기 endpoint의 정상 JSON을 확인한다. `/health`만으로 기능 정상 판정하지 않는다. 예상된 인증 401/권한 403/미등록·샘플 제외와 장애를 구분하고, 브라우저 Console의 미처리 오류·Network 5xx·누락 JS/CSS·CORS 오류가 없어야 한다. 토큰·개인정보는 캡처/공통 문서에 남기지 않는다.

### 실패 시 사용자 롤백

- 배포 전 빌드/검증 실패: 배포를 진행하지 않고 현재 서비스를 유지한다. Pages의 deploy가 실행되지 않은 build 실패는 새 사이트가 게시된 것이 아니다.
- Pages 게시 후 회귀: 배포 전 기록한 **정상 수동 Pages run**에서 Re-run all jobs를 사용해 이전 SHA를 다시 build/deploy한다. main push/PR run은 deploy가 없으므로 롤백 대상으로 선택하지 않는다. 재실행은 원래 GITHUB_SHA/GITHUB_REF를 사용하며 최초 실행 후 30일 이내 등의 제한이 있다([공식 재실행 안내](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)). 현재 repository variables로 다시 빌드하므로 코드와 설정을 함께 확인하고 이전 산출물과 byte 동일하다고 가정하지 않는다.
- Oracle deploy 자체 실패: receiver의 `Previous API restored and healthy` 출력과 `/health`를 확인한다. 자동 롤백 실패 문구가 있으면 반복 deploy/redeploy하지 않고 사용자가 기록된 `Rollback backup` 및 서비스 상태로 복구한다. 운영 원본·실패 후보·백업을 임의 삭제하지 않는다.
- API health는 통과했지만 기능 회귀: 같은 receiver와 호환되는 **이전 정상 mode=deploy 수동 run**의 SHA/입력을 확인하고 Re-run all jobs로 재배포한다. 현재 서비스 stop/start를 동반한다. mode=validate/package/redeploy run은 이전 정상 코드 배포를 의미하지 않는다. 같은 방식의 SHA 고정과 재실행 제한을 적용한다.
- 이전 run 재실행이 불가능하거나 호환되지 않으면 사용자가 해당 변경의 revert를 검토·main에 반영한 뒤 그 새 SHA의 CI와 배포를 진행한다. 이번 준비에서 revert PR을 만들거나 main을 수정하지 않는다. DB Migration·이력 수정·권한 변경은 롤백 절차에 포함하지 않는다. 복구 후 위 수동 확인을 다시 수행하고 최종 Pages/API SHA를 기록한다.

완료: 순서/병합 조건·충돌 해결본·SHA 고정·배포/확인/롤백 절차 작성, 최신 main과 실행 코드 동일성 및 patch 적용 검사. 미완료: #40 최신 독립 리뷰, 사용자 실제 #41 충돌 반영/병합, 운영 배포와 브라우저·모바일 확인. 기존 로컬 HEAD/미커밋 diff/status/미추적50파일 지문은 동일하다. 다음 작업은 사용자의 위 순차 병합 및 확인이며 신규 기능 개발은 중지 상태다.

## Claude 40-M4 판단 및 최소 수정

사용자 제공 `/home/deck/projects/claude-followup-20261203/REVIEW-PR40-32bc1b6.md`를 수정 전에 읽었다(SHA256 `eae5f92c65bee7904cbd4afae0d5e88a4d2b94348ad2a551b2dedc22562a1c4e`). Claude 판정은 `32bc1b6`의 M1~M3 해결, 새 Medium 40-M4로 병합 보류다. 보고서와 Claude 파일은 변경하지 않았다.

**판단: 병합 전 필수 수정.** 다음 근거를 확인한 뒤 수정했으며 보안 문제로 과장하지 않는다.

| 요청 판단 | 결과 |
|---|---|
| 실제 운영 발생 가능성 | KRX provider가 `LIST_SHRS`를 일봉의 `listedShares`로 전달한다. 소량 발행/소각과 평범한 반대 방향 시가 움직임이 동시에 있으면 현재 피드에서도 조건이 성립할 수 있다. 실제 운영 빈도·종목 수는 미측정이다 |
| 종목·기능 범위 | 이력의 주식수가 변한 KRX 종목 중 반대 비율 가격 조건과 겹치는 종목. 관심종목/상세/차트/주봉, EMA·SMA·RSI·MACD·ATR·추세·위험 및 기간수익률의 공통 입력에 영향. 현 미국 피드는 주식수 이력을 제공하지 않아 이 M4 조건의 직접 영향은 없음 |
| 금융 분석 정확성 | 정상 가격 경계를 의심 구간으로 잘못 분리해 지표 seed를 재시작한다. +1% 주식수/-1% 시가 사례에서 같은 실제 가격 이력의 RSI 86.0235가 94.9951로 바뀌고 SMA200·1/3/6개월 수익률은 N/A. 단순 경고 문구/편의성 문제가 아님 |
| 퇴행 여부 | `6899b61`에서는 보존하던 정상 이력이 `32bc1b6`의 최소 크기 제거로 잘리는 새 퇴행. 소량 변동 4개를 유효한 정수 주식수/거래량 fixture로 독립 재현했다 |
| 수정/후속 분리 | 잘못된 유효 지표값과 입력 구간에 직접 영향이 있어 M4는 수정한다. 주식수 변경일 경고가 긴 Low는 후속 표시 개선으로 분리한다 |
| 난이도·작업 범위 | 낮음. 공통 품질 추정 한 곳 + 테스트/테스트 전용 fixture, 3개 파일. DB/API/권한/공급자/새 UI 개발 불필요 |

PR #40 수정 Head **`0e9df8259b25bf4e3f52c7bb47575466a3359add`**, 직전 검토 Head `32bc1b67f1224e0a8c72d0ce5a86738e05c3b784`, 공통 Base `25a30b20be20dab1faeb505402c0ac01482fafe1`.

공식 정보가 없는 가격·주식수 역비율 추정에만 `abs(log(shareRatio)) >= log(1.05)`의 최소 크기(1.05배 또는 역수)를 두었다. 이는 검증된 기업행위 경계가 아니라 일상 소량 변동을 과도하게 추정하지 않기 위한 정책이다. 작은 주식수 변경일 경고는 모두 남긴다. 공식 split/reverse-split/capital-change/cash-dividend 정보와 검증된 조정 데이터 요구는 크기와 무관하게 유지하며, 설명되지 않은 큰 가격 갭도 기존 보호를 유지한다. 5%/10%와 기존 5:1 분할 보호는 유지했다. 공식 feed 없는 더 작은 실제 기업행위를 모두 식별할 수 있다는 주장은 하지 않는다.

검증: 기업행위 28개 + 관심종목/API/상세 SSR 7개 = **35 PASS**, typecheck 및 diff --check PASS. 신규 범위는 주식수 +0.1/+0.5/±1%와 최소 크기 경계 아래 변동, 39회 반복 소량 변동, 정수 fixture, 공식 작은 행위/큰 갭, 5% 역방향 변동이다. 정상 사례의 모든 지표가 주식수만 고정한 동일 가격·거래량 기준값과 일치하고, 전체 320/400봉 및 기간수익률을 유지함을 확인했다. 5:1·10%/5%·실제 급락·가격 돌파/거래량 구분 등 같은 파일의 관련 회귀도 통과했다. 최초 새 fixture의 비정수 거래량/고정 상승 추세 기대를 바로잡았고 최종 35개가 통과했다.

출력 `/tmp/finance-pr40-m4-{before,after}-20261203.json`, 로그 `/tmp/finance-pr40-m4-{targeted,typecheck}-20261203.log` 보존. 전체 로컬 테스트·전체 독립 리뷰·실제 브라우저/운영 검증은 반복하지 않았다. 새 Head의 전체 CI는 기존 workflow가 자동 실행하며 결과는 PR에서 확인한다. Claude의 `32bc1b6` 리뷰를 수정 Head 독립 승인으로 표시하지 않는다. 기존 #39 → #42 → #40 → #41 병합 순서/배포 안내를 유지하고 M4 수정 diff 및 새 CI만 확인한다. 새 PR·main 병합·운영 DB 쓰기/Migration·배포·재시작 없음.
