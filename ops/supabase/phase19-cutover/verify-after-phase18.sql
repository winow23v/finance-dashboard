-- Read-only. Expected after Phase 18 only (SEC not yet applied) with the gate closed.
-- Prints a report, then FAILS with 'VERIFY MISMATCH: <checks>' on any unexpected value; the last line is the PASS sentinel.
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
do $$
declare
  bad text[] := '{}';
  writes text[] := array['finance_stage_fundamentals','finance_review_fundamentals','finance_store_annual_filing'];
  internal text[] := array['finance_has_newer_filing','finance_invalidate_evaluations','finance_reconcile_filing_observation',
    'finance_record_initial_filing_observation','finance_store_instrument','finance_store_reports','finance_has_publication_successor'];
  obs regclass := to_regclass('public.finance_annual_filing_observations');
begin
  if (select string_agg(version, ',' order by version) from supabase_migrations.schema_migrations)
     is distinct from '202611210001,202611210002,202611230001,202611280001,202611300001' then bad := bad || 'history'::text; end if;
  if (select count(distinct proname) from pg_proc where pronamespace = 'public'::regnamespace and proname = any(writes)) <> 3
    then bad := bad || 'write-rpc-missing'::text; end if;
  if exists (select 1 from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r(n)
    where p.pronamespace = 'public'::regnamespace and p.proname = any(writes) and has_function_privilege(r.n, p.oid, 'execute'))
    then bad := bad || 'write-rpc-executable'::text; end if;
  if (select count(distinct proname) from pg_proc where pronamespace = 'public'::regnamespace and proname = any(internal)) <> 7
    then bad := bad || 'internal-function-missing'::text; end if;
  if exists (select 1 from pg_proc p cross join unnest(array['anon','authenticated','service_role']) r(n)
    where p.pronamespace = 'public'::regnamespace and p.proname = any(internal) and has_function_privilege(r.n, p.oid, 'execute'))
    then bad := bad || 'internal-function-executable'::text; end if;
  if obs is null then bad := bad || 'observations-missing'::text;
  else
    if not (select relrowsecurity from pg_class where oid = obs) then bad := bad || 'observations-rls'::text; end if;
    if exists (select 1 from unnest(array['anon','authenticated','service_role']) r(n)
      where has_table_privilege(r.n, obs, 'select, insert, update, delete')) then bad := bad || 'observations-grant'::text; end if;
    if exists (select 1 from public.finance_annual_filings f where not exists (
      select 1 from public.finance_annual_filing_observations o where (o.corp_code, o.business_year, o.report_code, o.scope, o.receipt_id, o.source_hash)
        = (f.corp_code, f.business_year, f.report_code, f.scope, f.receipt_id, f.source_hash))) then bad := bad || 'backfill-incomplete'::text; end if;
  end if;
  -- Either SEC is not applied yet, or it was pre-applied outside this cutover and is fully in effect.
  if not coalesce((select 'security_barrier=true' = any(reloptions) and (not 'security_invoker=true' = any(reloptions) or ('security_invoker=true' = any(reloptions)
      and not exists (select 1 from unnest(array['anon','authenticated','service_role']) r(n) where has_table_privilege(r.n, c.oid, 'select, insert, update, delete, truncate, references, trigger')
        or has_any_column_privilege(r.n, c.oid, 'select, insert, update, references') or has_function_privilege(r.n, 'public.rls_auto_enable()', 'execute'))
      and not exists (select 1 from pg_rewrite w join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = w.oid
        where w.ev_class = c.oid and d.refclassid = 'pg_class'::regclass and d.refobjid = 'auth.users'::regclass)))
    from pg_class c where c.oid = to_regclass('public.finance_published_fundamentals')), false) then bad := bad || 'view-options'::text; end if;
  if not exists (select 1 from pg_event_trigger where evtname = 'ensure_rls' and evtenabled <> 'D') then bad := bad || 'ensure-rls'::text; end if;
  if bad <> '{}' then raise exception 'VERIFY MISMATCH: %', array_to_string(bad, ','); end if;
end;
$$;
select 'VERIFY_PHASE18', 'PASS';
rollback;
