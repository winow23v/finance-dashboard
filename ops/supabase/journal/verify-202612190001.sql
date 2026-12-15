-- Read-only checks after applying 202612190001.
select c.relname, c.relrowsecurity as rls_on from pg_class c where c.oid = 'public.finance_journal_entries'::regclass;
select polname, polpermissive, polroles::regrole[] from pg_policy where polrelid = 'public.finance_journal_entries'::regclass;
-- expected: only service_role (select, insert, update); nothing for anon, authenticated, public
select grantee, privilege_type from information_schema.role_table_grants where table_schema = 'public' and table_name = 'finance_journal_entries' order by 1, 2;
-- expected: 4 functions, security invoker (prosecdef false), grantees = service_role only
select p.proname, pg_get_function_identity_arguments(p.oid), p.prosecdef, array(select grantee::regrole::text from aclexplode(p.proacl)) as grantees
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'finance_journal_%' order by 1;
-- expected: 0 before anyone writes; existing data untouched:
select count(*) as entries from public.finance_journal_entries;
select count(*) as members from public.finance_members;
select count(*) as portfolio_trades from public.finance_portfolio_transactions;
select count(*) as challenge_trades from public.finance_challenge_trades;
