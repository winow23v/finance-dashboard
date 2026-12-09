# 개발 재개 상태

조사일: 2026-12-03 KST. 기준 원격 main: `25a30b20be20dab1faeb505402c0ac01482fafe1` (실제 fetch 후 확인). [공동 규칙](RULES.md).

| 영역 | 상태 | 검증 범위와 남은 조건 |
| --- | --- | --- |
| 원격 main 및 지정 PR | PASS | #31·33·34·36·37 병합, 해당 PR의 미해결 인라인 스레드 0개 |
| 원래 작업 폴더 보존 | PASS | 기존 main은 233커밋 뒤, 다수 미커밋 변경. 별도 `/tmp/finance-phase0-resume`에서만 작업 |
| Phase 0 조사 | PARTIAL | 저장소·PR·백업·격리 검증 완료, 현재 운영 조회는 SSH 인증 실패로 UNVERIFIED |
| 백업 파일 무결성 | PASS | `phase18-2-086v7dr3`, SHA256SUMS 24개 일치, 아카이브 목차 읽기 성공, 0700/0600 확인 |
| 과거 Vault 제외 복원 영수증 | PARTIAL | 기존 영수증은 35테이블 지문·스키마·권한 비교 PASS_REPORTED. dump digest 바인딩이 없어 도구의 복원 종합은 UNVERIFIED. 새 전체 복원 성공으로 확대하지 않음 |
| 전체 플랫폼 복원 | FAIL | 같은 영수증에서 `supabase_vault 0.3.2` 부재로 FAIL. Auth 서비스/OAuth/JWT 복구는 UNVERIFIED |
| 과거 GUC 오류의 코드 수정 | PASS | PR #37 실제 Migration, 합성 PG17 비슈퍼유저 실행에서 42501 없음, 권한 추가 없음 |
| 실제 백업 복원 사본 Migration 검증 | PASS | `phase18-2-086v7dr3`의 Vault 제외 복원 사본에서 양 순서·원래 역할/parameter ACL·RLS·동시성·롤백 확인. 새 전체 플랫폼 복원은 아님 |
| 운영 Migration | PASS (2026-12-09, 범위: 이력·ACL·RLS) | Phase 19 통합 실행으로 202611300001·202612020001(SEC, 이력 반영만)·202612090001 적용. 최종 이력 7건, deny 정책 8개, 쓰기 RPC 4개 service_role 전용, 검증 sentinel 3종 PASS, API 200. 서비스·UI 동작은 아래 UNVERIFIED |
| 기존 기능 회귀 | PASS | Node 231개, Oracle 릴리스 shell 회귀, Python 운영 도구 20개, 타입·빌드·정적 감사 통과 |
| 수집기 Python 전체 검증 | UNVERIFIED | 현재 개발 컨테이너에 pytest/yfinance/pandas 미설치. 설치·호출·수집 활성화하지 않음 |
| Lint | PENDING | 저장소에 lint 스크립트/설정 없음. typecheck를 lint PASS로 표시하지 않음 |
| 실제 모바일·JWT·성능·메모리 | UNVERIFIED | 이번 변경은 UI/API 실행 경로를 바꾸지 않음. 별도 실제 검증 필요 |
| FD-P0-001 | PARTIAL | 구현·17개 테스트·기존 무결성/회귀 검증 완료. Claude 보완 재검토 Critical/High 0, M1/L1 해결. 구현 Head CI 3개 성공, Draft #39 유지·사용자 최종 승인 대기 |
| PR #38 / #55 | PASS (병합) | #38 `f2b9832`, #55 `6a36d91`. CR-01 코드 수정과 운영 적용 모두 CLOSED |
| Draft #15 | PARTIAL | GA4 준비, mergeable=false. 현재 분석 수집 활성화나 충돌 해소는 이번 범위 밖 |
| Phase 19~25 확장 | PENDING | 기존 구현과 요구사항 차이 및 작업 순서는 TASKS 참조. 전부 구현했다고 보고하지 않음 |
| 신규 백업(Phase 19 A) | PASS(무결성·범위 복구) | `phase18-2-icpy18ww` SHA256 PASS, 직전 백업과 비교 분류 PASS, Vault 제외 범위 복구 비교 PASS. 전체 플랫폼 복원 FAIL(Vault), OAuth/JWT 복구 UNVERIFIED 유지 |
| 운영 점검(사용자) | PARTIAL | 사용자 서비스 점검에서 관심종목·일부 데이터 표시 지연, 관심종목 추가/삭제 시 전체 로딩 화면, 갱신 시 작업 흐름 끊김이 보고됨(수정은 `fix/watchlist-nonblocking-refresh`, 운영 반영 전). Security Advisor, Google OAuth, Email Provider, Oracle 상태, Codex 독립 리뷰 결과는 미수령(UNVERIFIED). Phase 19 DB Migration 자체는 COMPLETE 유지 |
| FINANCE_STORAGE_SYNC / Phase 18-3 | 0 유지 / BLOCKED | Phase 19 실행은 VPS를 변경하지 않음. 값은 이번에 재확인하지 않음. 활성화·18-3은 별도 승인 |

운영 DB/이력 쓰기 0회. 운영 서비스 재시작·배포·강제 수집·신규 API 키·ARM 작업 없음. 현재 운영 설정을 조회하지 못했으므로 `FINANCE_STORAGE_SYNC`의 실제 현재 값은 UNVERIFIED이며 변경하지 않았다.

상세 근거: [Phase 0 조사](PHASE0-20261203.md). 검토 및 최종 Head 결과는 [REVIEW](REVIEW.md)에 기록한다.
