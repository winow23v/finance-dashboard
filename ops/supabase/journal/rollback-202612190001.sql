-- Rollback of 202612190001 (investment journal). Removes ONLY the journal objects; no ledger, member or other table is touched.
-- The journal entries themselves are deleted with the table: take a backup first if any were written. Deploy the previous API/Pages first.
begin;
drop function if exists public.finance_journal_list(uuid, jsonb);
drop function if exists public.finance_journal_delete(uuid, uuid, integer);
drop function if exists public.finance_journal_save(uuid, text, uuid, integer, uuid, jsonb);
drop function if exists public.finance_journal_json(uuid);
drop table if exists public.finance_journal_entries;
commit;
