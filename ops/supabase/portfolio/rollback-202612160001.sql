-- Rollback for 202612160001_finance_portfolio.sql. Removes only what that migration created.
-- Every recorded account, trade and top-up is lost: export the three tables first if any member has used them.
begin;
set local lock_timeout = '5s';
drop function if exists public.finance_portfolio_reset(uuid, uuid, integer);
drop function if exists public.finance_portfolio_topup(uuid, uuid, uuid, numeric);
drop function if exists public.finance_portfolio_trade(uuid, uuid, text, uuid, integer, uuid, jsonb);
drop function if exists public.finance_portfolio_cash_shortfall(uuid);
drop function if exists public.finance_portfolio_newly_short(jsonb, jsonb);
drop function if exists public.finance_portfolio_held(uuid, text, text, text);
drop function if exists public.finance_portfolio_read(uuid);
drop function if exists public.finance_portfolio_state(uuid);
drop table if exists public.finance_portfolio_cash_ledger;
drop table if exists public.finance_portfolio_transactions;
drop table if exists public.finance_portfolio_accounts;
commit;
