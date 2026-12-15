-- Rollback for 202612150001_finance_member_analytics_consent.sql. Removes only what that migration created.
-- The recorded choices and their history are lost: export both tables first if any member has answered.
begin;
set local lock_timeout = '5s';
drop function if exists public.finance_write_analytics_consent(uuid, boolean, text, integer);
drop function if exists public.finance_read_analytics_consent(uuid);
drop table if exists public.finance_member_analytics_consent_history;
drop table if exists public.finance_member_analytics_consent;
commit;
