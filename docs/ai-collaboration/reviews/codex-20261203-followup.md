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
