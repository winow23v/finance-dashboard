-- Reopen after Phase 18 (+SEC) verified. Restores the migration-intended ACL.
begin;
set local lock_timeout = '3s';
grant execute on function public.finance_stage_fundamentals(jsonb) to service_role;
grant execute on function public.finance_review_fundamentals(text, text, text) to service_role;
grant execute on function public.finance_store_annual_filing(jsonb) to service_role;
commit;
