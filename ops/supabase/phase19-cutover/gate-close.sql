-- Phase 19 write gate (CLOSE). Run as postgres. Catalog-only; no table locks; running transactions unaffected.
begin;
set local lock_timeout = '3s';
revoke execute on function public.finance_stage_fundamentals(jsonb) from service_role;
revoke execute on function public.finance_review_fundamentals(text, text, text) from service_role;
commit;
