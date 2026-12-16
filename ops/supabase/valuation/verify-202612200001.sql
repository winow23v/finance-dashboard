-- Read-only checks after applying 202612200001.
select c.relname, c.relrowsecurity as rls_on from pg_class c where c.oid = 'public.finance_account_valuations'::regclass;
select polname, polpermissive, polroles::regrole[] from pg_policy where polrelid = 'public.finance_account_valuations'::regclass;
-- expected: only service_role (INSERT, SELECT, UPDATE); nothing for anon, authenticated, public
select grantee, privilege_type from information_schema.role_table_grants where table_schema = 'public' and table_name = 'finance_account_valuations' order by 1, 2;
-- expected: 3 functions, security invoker (prosecdef false), grantees = service_role only (besides the owner)
select p.proname, pg_get_function_identity_arguments(p.oid), p.prosecdef, array(select grantee::regrole::text from aclexplode(p.proacl)) as grantees
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'finance_valuation_%' order by 1;
-- expected: 0 until the job is enabled; existing data untouched:
select count(*) as valuations from public.finance_account_valuations;
select count(*) as members from public.finance_members;
select count(*) as portfolio_trades from public.finance_portfolio_transactions;
select count(*) as challenges, count(result) as settled from public.finance_challenges;
