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
