-- Authorized read-only operational preflight; keep all output private.
-- This file does not test a setter, create functions or modify history.
begin transaction read only;
set local statement_timeout='15s';
select current_user, current_setting('server_version'), current_setting('transaction_read_only');
select rolname,rolsuper,rolbypassrls,rolinherit from pg_roles
where rolname in ('postgres','anon','authenticated','service_role','authenticator');
select name,context,vartype,source from pg_settings where name='finance.filing_reconciliation';
select parname,paracl from pg_parameter_acl where parname='finance.filing_reconciliation';
select r.rolname,has_parameter_privilege(r.oid,'finance.filing_reconciliation','SET') as parameter_set,
 has_function_privilege(r.oid,'pg_catalog.current_setting(text,boolean)','EXECUTE') as can_read_setting,
 has_function_privilege(r.oid,'pg_catalog.set_config(text,text,boolean)','EXECUTE') as can_call_set_config
from pg_roles r where r.rolname in ('postgres','anon','authenticated','service_role');
select version,name,encode(sha256(convert_to(array_to_string(statements,E'\n'),'UTF8')),'hex') as statements_digest
from supabase_migrations.schema_migrations order by version;
select p.oid::regprocedure,p.proowner::regrole,p.proacl,p.proconfig from pg_proc p
join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
and p.proname in ('finance_store_annual_filing','finance_stage_fundamentals','finance_review_fundamentals','rls_auto_enable');
select c.oid::regclass,c.relowner::regrole,c.relacl,c.reloptions from pg_class c
where c.oid='public.finance_published_fundamentals'::regclass;
select attname,attacl from pg_attribute
where attrelid='public.finance_published_fundamentals'::regclass and attnum>0 and not attisdropped;
rollback;

-- Additional checks only: complements the user's confirmed four-version
-- history, absent observation table/column and production role attributes.
-- Run this block in Production and every identified permanent DB. Keep the
-- output private. A missing function is expected before Phase 18.
begin transaction read only;
set local statement_timeout='15s';
set local search_path='';
with expected(signature) as (values
 ('public.finance_record_initial_filing_observation()'),
 ('public.finance_has_newer_filing(text,jsonb,date)'),
 ('public.finance_invalidate_evaluations(text)'),
 ('public.finance_reconcile_filing_observation()'),
 ('public.finance_store_instrument(public.finance_instruments)'),
 ('public.finance_store_reports(text,jsonb,date,timestamptz)'),
 ('public.finance_store_annual_filing(jsonb)'),
 ('public.finance_has_publication_successor(public.finance_fundamental_snapshots)')
)
select signature,to_regprocedure(signature) is not null as exists_in_database
from expected order by signature;
select n.nspname,c.relname,t.tgname,pg_get_triggerdef(t.oid) as definition
from pg_trigger t join pg_class c on c.oid=t.tgrelid
join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and not t.tgisinternal and
 (t.tgname in ('finance_record_initial_filing_observation','finance_reconcile_filing_observation')
  or c.relname='finance_annual_filing_observations');
select p.oid::regprocedure as signature,p.proowner::regrole,p.proacl,p.proconfig,
 encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') as definition_sha256,
 p.prosrc like '%filing_invalidated%' as uses_phase18_column,
 p.prosrc like '%finance_store_reports%' as uses_phase18_helper
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in ('finance_stage_fundamentals','finance_review_fundamentals');
select n.nspname,c.relname,c.relkind
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname like 'finance_annual_filing_observations%';
select evtname,evtowner::regrole,evtenabled,evtfoid::regprocedure
from pg_event_trigger where evtname='ensure_rls';
rollback;
