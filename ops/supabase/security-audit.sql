-- Read-only catalog evidence. Contains definitions/ACLs, never user rows or JWTs.
begin transaction read only;
set local statement_timeout = '15s';
select version(), current_user, current_setting('server_version_num')::int >= 150000 as supports_security_invoker;
select rolname, rolsuper, rolinherit, rolbypassrls from pg_roles
where rolname in ('anon','authenticated','service_role','postgres','authenticator');
select member::regrole, roleid::regrole, inherit_option, set_option from pg_auth_members
where member in (select oid from pg_roles where rolname in ('anon','authenticated','service_role','postgres','authenticator'));
select n.nspname, c.relname, c.relkind, c.relowner::regrole, c.relacl, c.reloptions,
  case when c.relkind = 'v' then pg_get_viewdef(c.oid, true) end as definition
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname like 'finance_published_funda%';
-- Recursively inspect dependencies through nested views, preserving all paths.
with recursive deps(root, object_oid, path) as (
  select c.oid, c.oid, array[c.oid] from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relname like 'finance_published_funda%'
  union all
  select d.root, p.refobjid, d.path || p.refobjid from deps d
  join pg_rewrite w on w.ev_class=d.object_oid
  join pg_depend p on p.classid='pg_rewrite'::regclass and p.objid=w.oid and p.refclassid='pg_class'::regclass
  where not p.refobjid=any(d.path)
)
select distinct root::regclass, object_oid::regclass, object_oid='auth.users'::regclass as references_auth_users from deps;
select distinct c.oid::regclass as dependent_view, d.refobjid::regclass as referenced_object
from pg_depend d join pg_rewrite w on d.classid='pg_rewrite'::regclass and w.oid=d.objid
join pg_class c on c.oid=w.ev_class
where d.refclassid='pg_class'::regclass and d.refobjid='public.finance_published_fundamentals'::regclass
and c.oid<>d.refobjid;
select n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relacl,
  r.rolname, has_schema_privilege(r.oid,n.oid,'USAGE') as schema_usage,
  has_table_privilege(r.oid,c.oid,'SELECT') as can_select,
  has_any_column_privilege(r.oid,c.oid,'SELECT') as can_select_any_column,
  has_table_privilege(r.oid,c.oid,'INSERT') as can_insert,
  has_table_privilege(r.oid,c.oid,'UPDATE') as can_update,
  has_table_privilege(r.oid,c.oid,'DELETE') as can_delete
from pg_class c join pg_namespace n on n.oid=c.relnamespace
cross join pg_roles r where r.rolname in ('anon','authenticated','service_role','postgres')
and ((n.nspname='public' and c.relname like 'finance_%' and c.relkind in ('r','v','p'))
or (n.nspname='auth' and c.relname='users')) order by n.nspname,c.relname,r.rolname;
select * from pg_policies where schemaname='public' and tablename like 'finance_%';
select p.oid::regprocedure, p.proowner::regrole, p.prosecdef, p.proacl, p.proconfig, pg_get_functiondef(p.oid)
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and (p.proname like 'finance_%' or p.proname='rls_auto_enable');
select r.rolname, has_function_privilege(r.oid,'public.rls_auto_enable()','EXECUTE') as can_execute
from pg_roles r where r.rolname in ('anon','authenticated','service_role','postgres');
select evtname, evtowner::regrole, evtenabled, evtevent, evttags, evtfoid::regprocedure
from pg_event_trigger order by evtname;
select conrelid::regclass, conname, pg_get_constraintdef(oid) from pg_constraint
where confrelid='auth.users'::regclass;
select n.nspname, p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname not in ('pg_catalog','information_schema') and p.prosrc ~* 'auth[.]users';
select defaclrole::regrole, defaclnamespace::regnamespace, defaclobjtype, defaclacl from pg_default_acl;
select version, name from supabase_migrations.schema_migrations order by version;
rollback;
