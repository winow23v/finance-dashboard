# Codex → Claude 인계

[공동 규칙](RULES.md)을 먼저 읽는다. 이 문서는 리뷰 요청이며 운영 실행 지시가 아니다.

| 항목 | 값 |
| --- | --- |
| 작업 ID | FD-P0-001 |
| 목적 | 기존 상태 조사와 백업 무결성/복원 범위의 재현 가능한 분리 검증 |
| 구현 담당 | Codex |
| 독립 검증 | Claude Code, 구현 파일 동시 수정 금지 |
| Base SHA | `25a30b20be20dab1faeb505402c0ac01482fafe1` |
| 브랜치 | `audit/phase0-resume-20261203` |
| Worktree | `/tmp/finance-phase0-resume` |
| 수정 파일 | `.gitignore`, `.github/workflows/backup-evidence.yml`, `ops/supabase/verify-backup-evidence.py`, `ops/supabase/test-verify-backup-evidence.py`, `docs/ai-collaboration/{RULES,STATUS,TASKS,HANDOFF,REVIEW,DECISIONS,PHASE0-20261203}.md` |
| 범위 | 읽기 전용 파일 검증·합성 테스트·전용 CI·검증 근거/차이 문서 |
| 변경 금지 | 기존 사용자 worktree/미커밋 파일, PR #38 파일, src/vps-api 실행 코드, 기존 6개 Migration, 운영 DB/서비스/수집기/인증/ARM |
| 완료 조건 | 합성 테스트/무결성/회귀 통과, 해당 Head CI, Claude Critical/High 0, 스레드 0, 사용자 최종 승인 |

## 실행 가능한 오프라인 검증

```sh
python3 -I ops/supabase/test-verify-backup-evidence.py
git diff --check
```

기존 비공개 백업 검증의 인자 형식(원문/개인정보는 출력하지 않음):

```sh
python3 -I ops/supabase/verify-backup-evidence.py /private/backup \
  --restore-status restore-trial/restore-status.json \
  --expected-dump-sha256 RECORDED_64_HEX_DIGEST
```

`exit 0`은 체크섬·필수 파일·역할 안정성 검사가 성공했다는 뜻이다. DB 접속/실제 restore/Auth 복구/운영 승인 성공이 아니다. 과거 영수증은 `_REPORTED`로 구분하고, 인증된 독립 증거로 취급하지 않는다. 외부 dump 체크섬도 명시한 digest와의 일치일 뿐 백업 전체/영수증의 서명이나 출처 인증이 아니다.

영수증의 선택 `dumpSha256`이 실제 dump digest와 같을 때만 `receiptBoundToDump=true`다. 다른 dump digest는 실패한다. 기존 영수증처럼 이 필드가 없으면 다른 백업의 영수증일 수도 있으므로 결합 상태와 종합 `restoreEvidence.status`는 UNVERIFIED이며, 전체 PASS 주장도 승격하지 않는다. 과거 FAIL/제한 복원 주장은 `_REPORTED`로만 보존한다. 바인딩이 있어도 새 restore나 서명 검증은 아니다. `restoreEvidence.status=PARTIAL`은 바인딩된 영수증의 제한 복원 비교가 충족됐다는 의미로, 전체 플랫폼 판정과 별개다.

`vaultExcluded` 한 필드를 독립적으로 성공 판정에 사용하지 않는다. receiptBoundToDump와 종합 status/검증 범위를 함께 읽는다. 실패 출력은 파일·권한·형식·영수증을 포함한 검증 실패이며 dump 데이터 손상만을 의미하지 않는다.

## Claude 검토 요청

`git diff origin/main` 및 새 파일을 직접 읽고 민감정보 없이 검토한다. 구현을 수정하거나 원격/운영 접근을 하지 않는다. 실패/위험이 있으면 severity·파일/줄·재현 조건·사용자 영향·수정 권고를 보고한다. Critical/High가 없다는 결론과 실행하지 못한 검증도 명시한다.

특히 체크섬 누락/중복/경로 탈출/심볼릭 링크/FIFO/권한/역할 변경, 제한 복원과 전체 복원의 오판정, 비공개 정보 출력, 큰 파일 메모리 사용, 테스트의 실제 검증 의미, PR #38과의 중복 여부를 검토한다. [REVIEW](REVIEW.md)에 실제 결과를 기록한다.

다음 담당자는 원격 main과 #38 Head를 다시 확인한다. PR 설명의 과거 CI gap이나 transient RPC grant 창 설명은 최신 코드와 다를 수 있다. 운영 적용 승인·최신 카탈로그·JWT·Vault 전체 복원·별도 Security Review는 이 인계로 충족되지 않는다.

## 2026-12-04 — PR #41 병합 준비 (Codex)

- 작업 ID/목적: PR41-MERGE-PREP. 사용자가 병합한 #39·#42·#40의 최신 main을 기존 #41 브랜치에 반영하고 테스트 명령 충돌을 해결한다.
- Base: 원격 main `4e55947382cb7e7c08662647a3dcea9ba78e7b62`. 기존 PR Head `bf406341cafeab7f3bfc33d88afc485595d92844`.
- 대상 브랜치: `feat/cr03-fundamental-ratios-ui`. 격리 사본 `/tmp/finance-pr41-merge-20261204`에서 detached HEAD로 준비하며 사용자 dirty main/worktree는 보존한다.
- 수정 예정: `package.json`의 `scripts.test` 충돌 및 이 인계 기록. 나머지는 기존 main의 merge 결과만 반영한다. 추가 기능·신규 PR·전체 독립 리뷰 반복은 범위 밖이다.
- 기존 `/tmp/finance-pr41-package-union-20261203.patch` 파일이 없어 Git의 기존 통합 해결본 `0a774a15eb47ee0a46accb0f6cb0fe72f6e669a0`에서 복원했다. 패치 SHA-256 `3aa65ddf67ba2f1c234811742a16edab9e954a40fcbbaf3fa0e4e719fccacaaa` 및 해결 package.json SHA-256 `076f3dc9bc64238d38f0ad5eccecfbeb0f2df80017cf4bc9daba1c8647b36489`가 기존 기록과 일치한다. clean #41에서 apply --check PASS.
- 실제 충돌은 `package.json`의 `scripts.test` 한 곳이다. 양쪽 명령을 모두 보존하고 영향 회귀·typecheck·build·새 Head CI와 mergeable 상태를 확인한다.
- 운영 DB/Migration·수집 설정·서버 재시작·배포·main 병합은 하지 않는다. 실제 병합과 배포는 사용자가 직접 수행한다. 기존 브라우저/모바일 미검증 상태와 과거 독립 리뷰의 SHA 범위를 유지한다.
- 로컬 검증 PASS: `node --test src/services/technicalIndicators.test.mjs src/services/corporateActions.test.mjs`, `node --test --test-isolation=none src/services/watchlistAnalysis.test.mjs` (7개), `node --test --test-isolation=none src/services/fundamentals.test.mjs` (9개), `npm run typecheck`, API 모드 `npm run build`, `pages-audit.py --dist` (14 files / 0 findings), `git diff --check`. 기존 설치 의존성을 링크해 사용했고 lockfile은 수정하지 않았다. 설치부터 시작하는 전체 회귀는 새 Head CI에서 확인한다.
- package.json에서 양쪽의 모든 테스트 파일 및 기존 격리 실행 명령을 보존했다. `scripts.test` 외 JSON 필드는 양쪽과 동일하다. CR-03 기존 실행 코드/테스트는 기존 PR Head와 동일하며 main의 CR-02 실행 코드도 그대로 보존한다.
- 증거 로그: `/tmp/finance-pr41-{technical,watchlist,fundamentals,typecheck,build}-20261204.log`. CI 확인은 이 merge commit을 기존 PR 브랜치에 push한 뒤 수행하며 최종 Head SHA/CI/병합 가능 여부는 사용자 최종 보고에 기록한다. 커밋 시점 CI는 PENDING이며 과거 CI로 승격하지 않는다.

## 2026-12-09 — Phase 19 운영 전환 종료 기록 (Claude)

- 작업: Phase 19 통합 실행 결과 기록(문서만). 운영 DB·VPS·Migration 변경 없음, 재실행 없음.
- 결과: Approval A~D와 202612090001 적용 완료. 이력 7건, RLS deny 정책 8개, 쓰기 재개, API 200. CR-01 운영 적용, SEC-HOTFIX-01(이력 반영)·02 운영 적용 CLOSED.
- 백업: `phase18-2-icpy18ww` SHA256 PASS, 범위 복구 PASS, 전체 복원 FAIL(Vault), OAuth/JWT 복구 UNVERIFIED. Vault secrets 0 확인.
- 유지: FINANCE_STORAGE_SYNC=0, Phase 18-3 BLOCKED. 회원·관심종목·사용자 테이블은 행 수 감소만 비교(내용 변경 미검출).
- 미확인: 사용자 서비스 점검(OAuth·회원 승인·재무·관심종목·Email Provider), Security Advisor, Oracle 상태, Codex 독립 리뷰 결과.
- Phase 20 선행 조건: 위 미확인 항목 해소, FINANCE_STORAGE_SYNC 현재 값 재확인, 공급자 승인·재배포 범위(FD-19-002) 확정, 수집 활성화는 별도 사용자 승인.

## 2026-12-09 — 관심종목 비차단 갱신 수정 (Claude)

- 원인(재현 확인): (1) 회원 게이트가 `/api/v1/session` 확인이 실패·지연되면(30초 주기, 창 포커스, 401 이벤트) 승인된 회원의 App 전체를 unmount해 전체 로딩 화면과 스크롤·검색·선택 상태 손실이 발생. (2) 관심종목 추가/삭제가 낙관적 갱신 없이 서버 응답과 전체 목록 재조회까지 기다리며, 목록이 바뀔 때마다 모든 종목의 시세를 다시 조회.
- 수정: 게이트는 401·비승인 응답에서만 접근을 회수. 변경은 즉시 반영하고 클릭 순서로 전송, 종목별 중복 클릭 무시, 실패 시 해당 종목만 되돌리고 토스트. 새 종목만 시세 조회, 20개 배치를 최대 3개 병렬.
- 범위: 프런트엔드만. DB·RLS·Migration·VPS API·FINANCE_STORAGE_SYNC(0 유지)·Phase 18-3(BLOCKED) 변경 없음.

## 2026-12-09 — 화면 요청 점검 2차 (Claude)

- 전 단계: PR #56 병합(`5d5049a`), Pages 배포(workflow_dispatch 실행 성공)와 번들의 수정 문구를 확인함.
- 발견: `/api/v1/toss/*`는 모두 소유자(admin) 전용인데 일반 회원 화면이 관심종목에서 5초마다 `toss/stream/latest`를, 종목 상세에서 `toss/candles`를 3회 호출했다. 요청마다 서버는 토큰 확인과 회원 조회를 하므로 항상 실패할 호출이 서버 시간과 회원별 분당 60회 한도를 소모한다.
- 수정(프런트엔드만): 소유자가 아니면 해당 요청을 보내지 않고 서버와 같은 403 응답을 즉시 돌려줌. 소유자 여부는 `/session` 응답으로만 설정, 계정 변경·로그아웃·접근 상실 시 모든 요청 캐시와 공유 진행 요청을 비움.
- 가상 백엔드 30초 측정: 관심종목 화면 요청 8→3(toss 6→0), 종목 상세 5→2(toss 3→0).
- 미측정: 실제 운영 응답시간. 인증 API는 사용자 브라우저 Network 기록(HAR)이 필요하며 `ops/perf/har-summary.mjs`로 요약한다. 서버 인증 경로(요청마다 Supabase 토큰 확인+회원 조회, 캐시 없음)는 후보일 뿐 계측 전에는 수정하지 않는다.

## 2026-12-09 — 운영 HAR 기반 수정 (Claude, 브랜치 `fix/sec-rate-limit-and-toss-polling`)

- SEC `SEC_RATE_LIMITED`: 원인 후보를 코드에서 확인. (1) SEC 429/403 이후에도 사용자 요청마다 SEC를 다시 호출(쿨다운 없음), (2) 티커 목록 로드 실패 Promise를 변수에 영구 보관, (3) 실패한 작업 뒤의 다음 SEC 작업이 실행되지 않고 `undefined`를 반환하는 큐 결함. 수정: 쿨다운 동안 SEC 미호출, Retry-After 전달, 403은 속도 제한/접근 거부로 구분(SEC_ACCESS_DENIED), 마지막 정상 데이터(최대 7일, 원래 수집 시각 유지) 제공, 큐 복구. 실제 SEC 응답(429인지 403인지, User-Agent 문제인지)은 서버 로그 없이는 미확인.
- Toss 폴링: 거래 중이 아니면(최근 체결 없음 5회 연속) 15초 주기(서버 감시 임대 20초 이내)로 완화, 탭 복귀 시 즉시 1회. 거래 중 주기는 유지.
- 서버 계측: `Server-Timing`(token, member, total, 값은 시간만). 인증 경로: 동일 토큰·회원 조회의 동시 요청 공유(완료 후 재사용 없음), 회원 조회를 토큰 확인과 동시에 시작(검증된 사용자 id와 일치할 때만 사용).
- 미적용: 인증 결과 TTL 캐시(승인 취소 반영 지연 위험, Server-Timing 실측 후 판단), Toss 서버 캐시 SWR(수집 시각 표시 계약 변경 필요), CORS(nginx 설정이 이 저장소에 없음, 프리플라이트는 URL별 캐시).

## UI-V3 · 2026-12-10
- 담당: Codex. 목적: 금융 터미널 UI/UX 및 Unslop 품질 개선.
- Base: acaaafbee3b9c104911ecb0677c67d49a9b4ebb5 (origin/main, PR #63).
- Branch: feat/ui-design-system-v3; isolated worktree /tmp/finance-ui-design-system-v3.
- 범위: frontend tokens/layout/motion/watchlist/charts/search/login; review artifacts and browser checks.
- 제외: API/provider/cache/polling/auth/RLS/DB/VM/workflows; FINANCE_STORAGE_SYNC=0, Phase18-3 BLOCKED 유지.
- 완료: four installed skills applied, browser before/after + six widths/two themes, relevant checks/build, commit/push. User creates PR and deploys.
- 결과: shared tokens/shell/workspace/research/motion updated. Browser matrix 120 + login 24 + expanded analysis 12; 44 contrast pairs; 11 interaction groups PASS.
- 관련 테스트 6개 파일, typecheck/build/static audit PASS. Evidence: artifacts/ui-v3/AUDIT.txt and comparison.html. Production and protected data untouched.
