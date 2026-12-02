-- Reopen when Phase 18 was NOT applied (original ACL).
begin;
set local lock_timeout = '3s';
grant execute on function public.finance_stage_fundamentals(jsonb) to service_role;
grant execute on function public.finance_review_fundamentals(text, text, text) to service_role;
commit;
