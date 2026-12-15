-- Read-only checks after applying 202612160001.
select c.relname, c.relrowsecurity as rls_on from pg_class c
  where c.oid in ('public.finance_portfolio_accounts'::regclass, 'public.finance_portfolio_transactions'::regclass, 'public.finance_portfolio_cash_ledger'::regclass);
select polrelid::regclass, polname, polpermissive from pg_policy
  where polrelid in ('public.finance_portfolio_accounts'::regclass, 'public.finance_portfolio_transactions'::regclass, 'public.finance_portfolio_cash_ledger'::regclass);
select table_name, grantee, privilege_type from information_schema.role_table_grants
  where table_schema = 'public' and table_name like 'finance_portfolio_%' order by 1, 2, 3;
select p.proname, pg_get_function_identity_arguments(p.oid), p.prosecdef, array(select grantee::regrole::text from aclexplode(p.proacl)) as grantees
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'finance_portfolio_%' order by 1;
-- Existing data untouched:
select count(*) as members from public.finance_members;
