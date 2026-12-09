# Finance Dashboard 공동 작업 기준

기준: 2026-12-03 사용자 통합 작업지시서. Codex 구현과 Claude 독립 검토 모두 이 문서를 참조한다. 기존 사용자 지시가 우선한다.

- 작업 전 최신 fetch/main, status, 기존 지침과 관련 PR을 확인한다. 미커밋 변경, 기존 worktree, 로컬 문서를 보존한다.
- 작업 ID·목적·담당·Base SHA·브랜치·예정 파일·범위·변경 금지 영역·완료 조건을 HANDOFF에 먼저 기록한다. 같은 파일을 동시에 수정하지 않는다.
- 작은 기능 단위로 별도 브랜치와 Draft PR을 사용한다. main 직접 push, 강제 push, 자동 병합은 금지한다.
- 운영 Migration·DB 쓰기·수집 활성화에는 사용자 명시적 승인이 필요하다. 이 개발 요청은 운영 적용 승인이 아니다.
- 운영 API/DB/수집기 서비스를 중단·재시작하지 않는다. `FINANCE_STORAGE_SYNC=0`을 임의 변경하지 않는다. 별도 관리자 collect 경로도 승인 범위에 포함해야 한다.
- 신규 유료 API, Redis, 별도 서버, Docker 설치를 임의 진행하지 않는다. OCI ARM 프로비저닝은 별도 작업이다.
- 비밀값·OAuth/JWT·접속 문자열·백업 원문·회원 정보·비공개 카탈로그는 Git/PR/로그에 기록하지 않는다. 인증이 필요하면 보호된 기존 경로를 사용하고 채팅으로 비밀번호를 요구하지 않는다.
- 수치가 없으면 미제공/계산 불가로 표시한다. 실제 데이터와 DEMO, 원시·조정 가격, CFS·OFS, 연간·분기·TTM, 관측일·공표일·수집 시각을 구분한다.
- 실제 수급과 거래량 추정, 확인된 청산과 가격 위험 신호를 구분한다. 확정 매매 명령·자동 주문은 구현하지 않는다.
- 기존 RLS·승인제 Google 인증·FRED 공개 비활성화·자체 차트·디자인 토큰을 보존한다.
- 공급자별 비영리 이용과 웹 재배포 범위는 별도 확인한다. 키 미제공이나 미허용 공급자는 활성화하지 않는다.
- PASS는 명시한 범위의 실행 근거가 있을 때만 사용한다. PARTIAL/PENDING/BLOCKED/UNVERIFIED/FAIL을 보존한다. 과거 영수증은 현재 운영 상태의 증거가 아니다.
- 백업 체크섬, 재무 대상 복원, Vault 포함 전체 플랫폼 복원, 실제 Auth/OAuth/JWT 복구는 별도 판정한다.
- 완료에는 해당 Head CI PASS, Claude Critical/High 0건, 미해결 스레드 0건, 회귀·정합성 검증, 사용자 최종 승인이 필요하다. 병합·배포는 별도 단계다.

기록 위치: [STATUS](STATUS.md), [TASKS](TASKS.md), [HANDOFF](HANDOFF.md), [REVIEW](REVIEW.md), [DECISIONS](DECISIONS.md). 기존 운영 계획은 `ops/supabase/PHASE18-SEC-RELEASE-PLAN.txt`를 참조한다. 이 문서는 해당 계획의 실행 승인을 대신하지 않는다.
