-- Read-only. Expected after Phase 18 only (SEC not yet applied) with the gate closed.
begin transaction read only;
select 'history', string_agg(version, ',' order by version) from supabase_migrations.schema_migrations;
select 'rpc_acl', p.oid::regprocedure::text, coalesce(p.proacl::text,'<null>'), has_function_privilege('service_role',p.oid,'EXECUTE')
from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'finance\_%' order by 2;
select 'api_role_exec_on_internal_fns', count(*) from pg_proc p cross join (values ('anon'),('authenticated'),('service_role')) r(n)
where p.pronamespace='public'::regnamespace and p.proname in ('finance_has_newer_filing','finance_invalidate_evaluations','finance_reconcile_filing_observation',
  'finance_record_initial_filing_observation','finance_store_instrument','finance_store_reports','finance_has_publication_successor')
  and has_function_privilege(r.n,p.oid,'EXECUTE');
select 'observations_table', c.relrowsecurity, has_table_privilege('service_role',c.oid,'SELECT'), has_table_privilege('authenticated',c.oid,'SELECT')
from pg_class c where c.oid='public.finance_annual_filing_observations'::regclass;
select 'counts', (select count(*) from public.finance_annual_filings), (select count(*) from public.finance_annual_filing_observations),
  (select count(*) from public.finance_annual_accounts), (select count(*) from public.finance_fundamental_snapshots),
  (select count(*) from public.finance_fundamental_snapshots where filing_invalidated);
select 'view_options_expect_old', coalesce(reloptions::text,'<none>') from pg_class where oid='public.finance_published_fundamentals'::regclass;
select 'ensure_rls', evtenabled, evtfoid::regprocedure::text from pg_event_trigger where evtname='ensure_rls';
rollback;
