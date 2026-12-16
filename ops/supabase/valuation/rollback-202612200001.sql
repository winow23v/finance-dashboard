-- Rollback of 202612200001 (daily valuation records). Removes ONLY the valuation objects; no ledger, challenge, member or
-- other table is touched. The recorded days are deleted with the table and cannot be recreated for past dates in general:
-- take a backup first if any were written. Turn the job off (FINANCE_DAILY_VALUATION unset) and deploy the previous API/Pages first.
begin;
drop function if exists public.finance_valuation_read(uuid, text, uuid);
drop function if exists public.finance_valuation_save(uuid, text, uuid, integer, jsonb);
drop function if exists public.finance_valuation_targets(uuid, integer);
drop table if exists public.finance_account_valuations;
commit;
