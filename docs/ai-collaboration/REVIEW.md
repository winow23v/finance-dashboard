# FD-P0-001 검토 및 검증 기록

[공동 규칙](RULES.md), [작업 범위](HANDOFF.md). 기준 Base `25a30b2`. 검토 대상은 이 브랜치의 최종 구현 diff이며 GitHub PR의 Head SHA로 고정한다.

## Codex 실행 결과 — 2026-12-03

| 명령 | 결과·범위 |
| --- | --- |
| `git fetch origin` | PASS, main `25a30b20be20dab1faeb505402c0ac01482fafe1` |
| `npm ci --offline --ignore-scripts` 및 `--prefix vps-api` | PASS, 기존 캐시 사용, lockfile 변경 없음 |
| `npm test` | PASS: Node 64 + 4 + API 163 = 231개 및 기존 릴리스 shell 회귀 |
| `npm run typecheck` | PASS |
| `npm run build` | PASS, 기본 빌드. 운영 공개변수/API 모드 재현과 구분 |
| `python3 .github/scripts/pages-audit.py --dist dist` | PASS, 14파일/0 findings |
| `python3 -B -m unittest discover -s ops/oci-arm-monitor -v` | PASS, 20개. ARM 프로비저닝 실행 아님 |
| `python3 ops/supabase/test-security.py` | PASS, 합성 PG17, RLS/RPC/Auth 거부·상속/컬럼권한·롤백 |
| `python3 ops/supabase/test-phase18-integration.py` | PASS, 합성 PG17, 실제 Migration 양 순서·동시성·42501 회귀·롤백·역할/ACL 보존 |
| `python3 -I ops/supabase/test-verify-backup-evidence.py` | 초기 12개 PASS. Claude 지적 보완 후 17개, 호스트 Python 3.14 및 Ubuntu Python 3.12 모두 PASS |
| 새 verifier + 기존 `phase18-2-086v7dr3` | PASS: 무결성 24개, 외부 기록 dump digest 일치. 과거 전체 FAIL/제한 PASS는 REPORTED로 보존. 영수증에 dumpSha256 없어 receiptBoundToDump=false 및 복원 종합 UNVERIFIED, 실제 JWT UNVERIFIED |
| `pg_restore --list` 기존 dump | PASS. 아카이브 목차 읽기이며 실제 restore 성공과 구분 |
| 복원본 사본 Migration 검증 | PASS: Vault 제외 원본의 새 사본, 원래 역할·멤버십·parameter ACL 불변, 실제 Migration 양 순서·RLS/RPC·동시성·원자성·복구 통과, 서버 종료 확인. 첫 실행은 빈 관리 DB 선택으로 사전 점검 42P01 중단; 정확한 복원 DB로 재실행 |
| lint | PENDING: 스크립트/설정 없음 |
| Python 미국 수집기 | UNVERIFIED: 현재 컨테이너 pytest/yfinance/pandas 부재 |
| Oracle 현재 서비스/수집 상태 | UNVERIFIED: 기존 SSH 별칭 인증 실패. 다른 배포키로 우회하지 않음 |
| 실제 회원 JWT/모바일/응답 성능/메모리 | UNVERIFIED: 별도 운영/브라우저 검증 필요 |

테스트는 설치된 기존 Ubuntu Distrobox에서 Node 26.13.1/npm 11.20.0/PostgreSQL 17.12를 사용했다. 합성 DB는 Unix socket 전용이며 운영 자격증명을 사용하지 않았다. 비공개 사본 시험 로그/스키마/회원 원문은 Git에 포함하지 않는다.

## Claude 독립 검토

Claude Code가 구현 commit `5f1ddf4891e30fc04106d0426a3fd0a58de9fd29`를 Read/Grep/Glob만 사용해 독립 정적 검토했다. Critical/High 0건. 실행한 테스트/운영/비공개 백업을 직접 검증했다고 주장하지 않았다.

- Medium M1: 영수증이 다른 dump의 것일 수 있는 결합 정보 부재. 선택 dumpSha256 일치 검사와 receiptBoundToDump 필드를 추가했다. 미결합 영수증의 전체 PASS는 UNVERIFIED, 종합 status도 UNVERIFIED로 유지한다. 실제 기존 영수증은 수정하지 않았다.
- Low L1: 중첩 JSON RecursionError가 상수 JSON 오류 응답을 벗어남. CLI에서 명시적으로 처리하고 실제 깊은 JSON 회귀 추가.
- Low L4/L5: 종합 상태 범위 설명과 주요 미검증 경계 보완. full PASS/미결합/다른 dump/빈 필수 파일/누락 capture/symlink manifest/과대·깊은 receipt 테스트 추가.
- Low 선택 사항: 같은 UID 작성자의 device/hardlink/변경 경쟁에 대한 추가 강제 격리는 이 파일 증거 도구의 위협 범위 밖이다. snapshot/authenticity 검증을 주장하지 않는다. 문서/테스트 형식과 향후 capture 계약 변경은 별도 검토한다.

Claude가 보완 구현 commit `4c15dbf9020762a8826b1c086ba96d84e918f5e1`를 다시 독립 정적 검토했다. **Critical 0 / High 0, M1·L1 해결, 남은 material defect 없음**을 확인했다. 실제 테스트 실행을 주장하지 않았다. 남은 Low 한계는 self-reported digest의 비서명성, 미결합 제한 PASS_REPORTED의 단독 해석 위험, 일반 실패 응답의 넓은 범위와 같은 UID 변경 경쟁이다. 영수증 바인딩/종합 상태 설명을 HANDOFF에 보강했고 STATUS의 과거 복원 행을 PARTIAL로 정정했다. 이후 커밋은 이 리뷰/CI 결과를 기록하는 문서 변경뿐이다.

원문 응답은 로컬 검토 파일에 보존하며 계정/세션/비밀 정보를 Git에 포함하지 않는다. Claude 검토는 정적 검토로 한정되며 별도 Security Review나 실제 Auth 복구 시험을 대체하지 않는다.

## GitHub 완료 게이트

[Draft PR #39](https://github.com/winow23v/finance-dashboard/pull/39) 생성. 초기 Head `5f1ddf4`의 [오프라인 검사](https://github.com/winow23v/finance-dashboard/actions/runs/47061005118), [보안 rehearsal](https://github.com/winow23v/finance-dashboard/actions/runs/47061005090), [Pages 검사](https://github.com/winow23v/finance-dashboard/actions/runs/47061005040) 모두 success. 미해결 인라인 스레드 0개(조회 시점). 그 당시 보완 후 Head 검증은 대기였으며 아래 후속 결과로 갱신한다. main 병합과 운영 배포는 실행하지 않는다.

보완 구현 Head `4c15dbf`의 [오프라인 검사 47061527843](https://github.com/winow23v/finance-dashboard/actions/runs/47061527843), [보안 rehearsal 47061527853](https://github.com/winow23v/finance-dashboard/actions/runs/47061527853), [Pages 검사 47061527810](https://github.com/winow23v/finance-dashboard/actions/runs/47061527810) 모두 success. 해당 구현의 Claude 재검토 완료. 후속 문서 기록 커밋의 정확한 최종 Head/CI는 PR 메타데이터를 기준으로 확인한다. 사용자 최종 승인 PENDING, Draft 유지.

기존 PR #37 Code Review는 Head `5eec3ec`에 findings 없음이 확인됐다. 별도 Security Review 결과는 없음(UNVERIFIED). 새 Claude 코드 검토는 그 별도 서비스의 Security Review 결과를 대신하지 않는다.
