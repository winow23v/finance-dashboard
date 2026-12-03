-- Read-only. Usage: psql -v gate=<closed|reopen> -f verify-after-sec.sql
-- closed (right after Stage B): no API role may execute a write RPC. reopen (Approval D): anon/authenticated may not.
-- Prints a report, then FAILS with 'VERIFY MISMATCH: <checks>' on any unexpected value; the last line is the PASS sentinel.
begin transaction read only;
select set_config('phase19.gate', :'gate', true) as gate_mode;
select 'history', count(*), string_agg(version, ',' order by version) from supabase_migrations.schema_migrations;
select 'view', reloptions::text, has_table_privilege('anon','public.finance_published_fundamentals','SELECT') or has_table_privilege('authenticated','public.finance_published_fundamentals','SELECT') or has_table_privilege('service_role','public.finance_published_fundamentals','SELECT') as any_api_select,
  has_any_column_privilege('authenticated','public.finance_published_fundamentals','SELECT') as any_col
from pg_class where oid='public.finance_published_fundamentals'::regclass;
select 'rls_auto_enable_exec', r.n, has_function_privilege(r.n,'public.rls_auto_enable()','EXECUTE') from (values ('anon'),('authenticated'),('service_role')) r(n);
select 'ensure_rls', evtenabled, evtfoid::regprocedure::text from pg_event_trigger where evtname='ensure_rls';
select 'view_refs_auth_users', count(*) from pg_depend d join pg_rewrite w on d.classid='pg_rewrite'::regclass and w.oid=d.objid
  where w.ev_class='public.finance_published_fundamentals'::regclass and d.refobjid='auth.users'::regclass;
do $$
declare
  bad text[] := '{}';
  writes text[] := array['finance_stage_fundamentals','finance_review_fundamentals','finance_store_annual_filing'];
  api text[] := array['anon','authenticated','service_role'];
  v regclass := to_regclass('public.finance_published_fundamentals');
  gate text := current_setting('phase19.gate');
begin
  if gate not in ('closed', 'reopen') then raise exception 'unknown gate mode'; end if;
  if (select string_agg(version, ',' order by version) from supabase_migrations.schema_migrations)
     is distinct from '202611210001,202611210002,202611230001,202611280001,202611300001,202612020001' then bad := bad || 'history'::text; end if;
  if not coalesce((select 'security_barrier=true' = any(reloptions) and 'security_invoker=true' = any(reloptions)
    from pg_class where oid = v), false) then bad := bad || 'view-options'::text; end if;
  if v is null then bad := bad || 'view-missing'::text;
  else
    if exists (select 1 from unnest(api) r(n) where has_table_privilege(r.n, v, 'select') or has_any_column_privilege(r.n, v, 'select'))
      then bad := bad || 'view-api-select'::text; end if;
    if exists (select 1 from pg_depend d join pg_rewrite w on d.classid = 'pg_rewrite'::regclass and w.oid = d.objid
      where w.ev_class = v and d.refobjid = 'auth.users'::regclass) then bad := bad || 'view-refs-auth-users'::text; end if;
  end if;
  if to_regprocedure('public.rls_auto_enable()') is null then bad := bad || 'rls-auto-enable-missing'::text;
  elsif exists (select 1 from unnest(api) r(n) where has_function_privilege(r.n, 'public.rls_auto_enable()', 'execute'))
    then bad := bad || 'rls-auto-enable-executable'::text; end if;
  if not exists (select 1 from pg_event_trigger where evtname = 'ensure_rls' and evtenabled <> 'D') then bad := bad || 'ensure-rls'::text; end if;
  if (select count(distinct proname) from pg_proc where pronamespace = 'public'::regnamespace and proname = any(writes)) <> 3
    then bad := bad || 'write-rpc-missing'::text; end if;
  if exists (select 1 from pg_proc p cross join unnest(api) r(n) where p.pronamespace = 'public'::regnamespace and p.proname = any(writes)
    and (gate = 'closed' or r.n <> 'service_role') and has_function_privilege(r.n, p.oid, 'execute'))
    then bad := bad || 'write-rpc-executable'::text; end if;
  if bad <> '{}' then raise exception 'VERIFY MISMATCH: %', array_to_string(bad, ','); end if;
end;
$$;
select 'VERIFY_SEC', 'PASS';
rollback;
