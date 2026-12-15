-- Read-only checks after applying 202612150001 (run in a transaction that is rolled back).
select c.relname, c.relrowsecurity as rls_on from pg_class c
  where c.oid in ('public.finance_member_analytics_consent'::regclass, 'public.finance_member_analytics_consent_history'::regclass);
select polrelid::regclass, polname, polpermissive from pg_policy
  where polrelid in ('public.finance_member_analytics_consent'::regclass, 'public.finance_member_analytics_consent_history'::regclass);
select table_name, grantee, privilege_type from information_schema.role_table_grants
  where table_schema = 'public' and table_name like 'finance_member_analytics_consent%' order by 1, 2, 3;
select p.proname, pg_get_function_identity_arguments(p.oid), array(select grantee::regrole::text from aclexplode(p.proacl)) as grantees
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('finance_read_analytics_consent', 'finance_write_analytics_consent');
-- Existing data untouched:
select count(*) as members from public.finance_members;
