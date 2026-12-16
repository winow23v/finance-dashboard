v3.23 모의 지정가 주문 — Migration 202612210001 적용 및 복구 안내
==============================================================

파일
  적용   supabase/migrations/202612210001_finance_limit_orders.sql
  확인   ops/supabase/orders/verify-202612210001.sql   (읽기 전용)
  복구   ops/supabase/orders/rollback-202612210001.sql
  검증   ops/supabase/test-orders.py                   (로컬 PostgreSQL 17, 운영 접속 없음)

선행 조건
  202612160001, 202612170001, 202612180001, 202612200001 적용 완료.

내용
  - 새 테이블 public.finance_orders 1개 (RLS, anon/authenticated 차단, service_role select/insert/update).
  - 새 함수 finance_order_* 와 trigger 3개 (종료된 주문 불변, 챌린지 종료·포기 시 주문 종료, 모의 계좌 초기화 시 주문 취소).
  - 기존 함수 2개를 같은 시그니처로 교체: finance_portfolio_trade, finance_challenge_trade.
    바뀌는 것은 미체결 예약분을 가용 현금·수량에서 빼는 검사와, 지정가로 체결된 모의 거래의 수정·삭제 차단(메모·태그는 허용)뿐이다.
  - 기존 테이블의 컬럼과 row 는 변경하지 않는다. 데이터 이관·backfill 없음.

적용 순서
  1. Supabase DB 백업.
  2. 아래 row 수를 기록: finance_portfolio_accounts, finance_portfolio_transactions, finance_challenges,
     finance_challenge_trades, finance_account_valuations.
  3. 202612210001 전체를 한 번에 실행. 하나의 트랜잭션이라 중간 실패 시 아무것도 남지 않는다.
  4. verify-202612210001.sql 실행. 첫 결과의 ok 가 모두 true, 마지막 결과의 orders = 0, 나머지 row 수는 2번과 같아야 한다.
  5. v3.23 API 배포, 이어서 Pages 배포.

순서를 지켜야 하는 이유
  Migration 만 적용되고 이전 API 가 떠 있는 상태는 안전하다 (주문이 없으므로 기존 동작과 같다).
  Migration 없이 v3.23 API 를 띄우면 주문 기능만 503 ORDERS_UNAVAILABLE 이 되고 기존 기능은 동작한다.

복구
  - 주문이 한 건도 없을 때: rollback-202612210001.sql 실행. 교체했던 함수 2개가 이전 정의로 돌아간다.
  - 주문이 한 건이라도 있을 때: rollback 은 스스로 거부한다. 기능을 멈추려면 API 와 Pages 를 v3.22 로 되돌리고
    Migration 은 그대로 둔다. 체결은 멈추고, 남은 예약은 각 주문의 만료 시각(최장 당일 세션 종료)에 자동으로 풀린다.
  - 그보다 앞선 Migration 의 rollback 을 실행하려면 이 Migration 을 먼저 rollback 해야 한다.
