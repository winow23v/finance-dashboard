-- Read-only checks after applying 202612170001.
select c.relname, c.relrowsecurity as rls_on from pg_class c
  where c.oid in ('public.finance_challenges'::regclass, 'public.finance_challenge_trades'::regclass);
select polrelid::regclass, polname, polpermissive from pg_policy
  where polrelid in ('public.finance_challenges'::regclass, 'public.finance_challenge_trades'::regclass);
-- Expected: service_role INSERT/SELECT/UPDATE on finance_challenges and INSERT/SELECT on finance_challenge_trades; nothing for anon/authenticated.
select table_name, grantee, privilege_type from information_schema.role_table_grants
  where table_schema = 'public' and table_name like 'finance_challenge%' order by 1, 2, 3;
-- Expected: every function SECURITY INVOKER (prosecdef = false), executable by postgres/service_role only.
select p.proname, pg_get_function_identity_arguments(p.oid), p.prosecdef, array(select grantee::regrole::text from aclexplode(p.proacl)) as grantees
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'finance_challenge%' order by 1;
-- One running challenge per member is enforced by this index.
select indexdef from pg_indexes where tablename = 'finance_challenges' and indexname = 'finance_challenges_one_running';
-- Existing data untouched (the challenge tables start empty):
select count(*) as members from public.finance_members;
select (select count(*) from public.finance_challenges) as challenges, (select count(*) from public.finance_challenge_trades) as trades;
