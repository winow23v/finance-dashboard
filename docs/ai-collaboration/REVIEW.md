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
| `python3 -I ops/supabase/test-verify-backup-evidence.py` | PASS, 합성 파일 12개 테스트 |
| 새 verifier + 기존 `phase18-2-086v7dr3` | PASS: 무결성 24개, 외부 기록 dump digest 일치. 제한 복원 PARTIAL/전체 FAIL_REPORTED/실제 JWT UNVERIFIED |
| `pg_restore --list` 기존 dump | PASS. 아카이브 목차 읽기이며 실제 restore 성공과 구분 |
| 복원본 사본 Migration 검증 | PASS: Vault 제외 원본의 새 사본, 원래 역할·멤버십·parameter ACL 불변, 실제 Migration 양 순서·RLS/RPC·동시성·원자성·복구 통과, 서버 종료 확인. 첫 실행은 빈 관리 DB 선택으로 사전 점검 42P01 중단; 정확한 복원 DB로 재실행 |
| lint | PENDING: 스크립트/설정 없음 |
| Python 미국 수집기 | UNVERIFIED: 현재 컨테이너 pytest/yfinance/pandas 부재 |
| Oracle 현재 서비스/수집 상태 | UNVERIFIED: 기존 SSH 별칭 인증 실패. 다른 배포키로 우회하지 않음 |
| 실제 회원 JWT/모바일/응답 성능/메모리 | UNVERIFIED: 별도 운영/브라우저 검증 필요 |

테스트는 설치된 기존 Ubuntu Distrobox에서 Node 26.13.1/npm 11.20.0/PostgreSQL 17.12를 사용했다. 합성 DB는 Unix socket 전용이며 운영 자격증명을 사용하지 않았다. 비공개 사본 시험 로그/스키마/회원 원문은 Git에 포함하지 않는다.

## Claude 독립 검토

PENDING — Claude Code 로그인 및 실행 가능 여부만 확인. 최종 diff에 대한 읽기 전용 리뷰를 요청하고 실제 결과를 반영한다. 요청만으로 승인 처리하지 않는다.

## GitHub 완료 게이트

Draft PR 생성·최종 Head CI·미해결 스레드·사용자 승인: PENDING. main 병합과 운영 배포는 실행하지 않는다.

기존 PR #37 Code Review는 Head `5eec3ec`에 findings 없음이 확인됐다. 별도 Security Review 결과는 없음(UNVERIFIED). 새 Claude 코드 검토는 그 별도 서비스의 Security Review 결과를 대신하지 않는다.
