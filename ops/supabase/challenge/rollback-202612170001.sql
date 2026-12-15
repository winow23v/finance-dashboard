-- Rollback for 202612170001_finance_challenge.sql. Removes only what that migration created.
-- Every recorded challenge, trade and result is lost: export the two tables first if any member has used them.
begin;
set local lock_timeout = '5s';
drop function if exists public.finance_challenge_settle(uuid, jsonb);
drop function if exists public.finance_challenge_abandon(uuid, uuid, integer);
drop function if exists public.finance_challenge_trade(uuid, uuid, uuid, jsonb);
drop function if exists public.finance_challenge_join(uuid, uuid, integer, text, numeric, date, timestamptz);
drop function if exists public.finance_challenge_detail(uuid, uuid);
drop function if exists public.finance_challenge_read(uuid);
drop function if exists public.finance_challenge_due(interval);
drop function if exists public.finance_challenge_state(uuid, boolean);
drop function if exists public.finance_challenge_positions(uuid);
drop function if exists public.finance_challenge_held(uuid, text, text, text);
drop table if exists public.finance_challenge_trades;
drop table if exists public.finance_challenges;
drop function if exists public.finance_challenge_trades_frozen();
drop function if exists public.finance_challenges_settled_frozen();
commit;
