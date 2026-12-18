v3.25 모의 자동매매 — Migration 202612220001 적용 및 복구 안내
===========================================================

파일
  적용   supabase/migrations/202612220001_finance_auto_trading.sql
  확인   ops/supabase/autotrade/verify-202612220001.sql   (읽기 전용)
  복구   ops/supabase/autotrade/rollback-202612220001.sql
  검증   vps-api/autotrade.test.mjs (PGlite), ops/supabase/test-security.py (PostgreSQL 17)

선행 조건
  202612210001 까지 적용 완료.

내용
  - 새 테이블 4개: finance_auto_accounts, finance_auto_positions, finance_auto_orders, finance_auto_valuations
    (RLS, anon/authenticated 차단, service_role 최소 권한: accounts·orders 는 delete 없음, valuations 는 insert 만).
  - 새 함수 finance_auto_* 9개 (SECURITY INVOKER, search_path 고정, service_role 만 실행)와 trigger 3개.
  - 기존 테이블·함수·row 는 읽지도 바꾸지도 않는다. 기존 모의투자·챌린지·실전 계좌와 완전히 분리된 원장이다.

적용 순서
  1. Supabase DB 백업.
  2. 아래 row 수를 기록: finance_portfolio_accounts, finance_portfolio_transactions, finance_challenges,
     finance_challenge_trades, finance_orders, finance_account_valuations.
  3. 202612220001 전체를 한 번에 실행 (하나의 트랜잭션).
  4. verify-202612220001.sql 실행. 첫 결과의 ok 가 모두 true, 마지막 결과의 auto_accounts = 0, 나머지 row 수는 2번과 같아야 한다.
  5. v3.25 API 배포, 이어서 Pages 배포.

기본값 (코드가 배포돼도 자동매매는 켜지지 않는다)
  - API 환경 변수 AUTOTRADE_ENABLED=1 이 없으면 러너는 돌지 않고, 계좌를 시작(start)할 수 없다.
    일시정지·긴급 중지·종료는 항상 동작한다.
  - 새 계좌는 '일시정지' + '검증 모드(dry_run)'로 만들어진다. 검증 모드 → 모의 자동매매 전환과 시작은 소유자가 직접 한다.
  - 소유자 전용: 라우트는 access=admin, DB 는 service_role 전용.

순서를 지켜야 하는 이유
  Migration 만 적용되고 이전 API 가 떠 있는 상태는 안전하다 (새 테이블을 쓰는 코드가 없다).
  Migration 없이 v3.25 API 를 띄우면 자동매매 라우트만 503 AUTOTRADE_UNAVAILABLE 이 되고 기존 기능은 동작한다.

복구
  - 계좌가 한 건도 없을 때: rollback-202612220001.sql 실행.
  - 계좌가 있을 때: rollback 은 스스로 거부한다. 화면에서 계좌를 종료하고 AUTOTRADE_ENABLED 를 끄거나 이전 API 로 되돌리며 Migration 은 그대로 둔다.
