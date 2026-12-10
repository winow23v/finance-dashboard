-- Read-only checks after applying 202612100001 (run in a transaction that is rolled back).
select relrowsecurity as rls_on from pg_class where oid = 'public.finance_member_workspace'::regclass;
select polname, polpermissive from pg_policy where polrelid = 'public.finance_member_workspace'::regclass;
select grantee, privilege_type from information_schema.role_table_grants where table_schema = 'public' and table_name = 'finance_member_workspace' order by 1, 2;
select p.proname, pg_get_function_identity_arguments(p.oid), array(select grantee::regrole::text from aclexplode(p.proacl)) as grantees
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('finance_read_workspace', 'finance_write_workspace', 'finance_read_watchlist_dates');
-- Existing data untouched:
select count(*) as watchlist_rows from public.finance_member_watchlist;
