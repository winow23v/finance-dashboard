-- Rollback for 202612100001_finance_member_workspace.sql. Removes only what that migration created.
-- Export first if any member has saved a workspace: select user_id, revision, updated_at, document from public.finance_member_workspace;
begin;
set local lock_timeout = '5s';
drop function if exists public.finance_read_watchlist_dates(uuid);
drop function if exists public.finance_write_workspace(uuid, integer, jsonb);
drop function if exists public.finance_read_workspace(uuid);
drop table if exists public.finance_member_workspace;
commit;
