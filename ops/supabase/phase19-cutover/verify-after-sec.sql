begin transaction read only;
select 'history', count(*), string_agg(version, ',' order by version) from supabase_migrations.schema_migrations;
select 'view', reloptions::text, has_table_privilege('anon','public.finance_published_fundamentals','SELECT') or has_table_privilege('authenticated','public.finance_published_fundamentals','SELECT') or has_table_privilege('service_role','public.finance_published_fundamentals','SELECT') as any_api_select,
  has_any_column_privilege('authenticated','public.finance_published_fundamentals','SELECT') as any_col
from pg_class where oid='public.finance_published_fundamentals'::regclass;
select 'rls_auto_enable_exec', r.n, has_function_privilege(r.n,'public.rls_auto_enable()','EXECUTE') from (values ('anon'),('authenticated'),('service_role')) r(n);
select 'ensure_rls', evtenabled, evtfoid::regprocedure::text from pg_event_trigger where evtname='ensure_rls';
select 'view_refs_auth_users', count(*) from pg_depend d join pg_rewrite w on d.classid='pg_rewrite'::regclass and w.oid=d.objid
  where w.ev_class='public.finance_published_fundamentals'::regclass and d.refobjid='auth.users'::regclass;
rollback;
