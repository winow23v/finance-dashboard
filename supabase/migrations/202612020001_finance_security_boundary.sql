-- SEC-02/03. Review-only until the operator explicitly approves production DDL.
-- Independent of 202611300001: requires the first four finance migrations only.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

-- Fail closed on unexpected ownership or missing automatic RLS infrastructure.
do $$
begin
  if current_user <> 'postgres' or (select rolsuper from pg_roles where rolname = current_user) then
    raise exception 'Run as the existing NOSUPERUSER postgres owner';
  end if;
  if current_setting('server_version_num')::integer < 150000 then
    raise exception 'security_invoker requires PostgreSQL 15+';
  end if;
  if not exists (select 1 from pg_class where oid = 'public.finance_published_fundamentals'::regclass
    and relkind = 'v' and relowner = (select oid from pg_roles where rolname = 'postgres')) then
    raise exception 'Unexpected published view owner or kind';
  end if;
  if not exists (select 1 from pg_proc where oid = 'public.rls_auto_enable()'::regprocedure
    and prorettype = 'event_trigger'::regtype and prosecdef
    and proowner = (select oid from pg_roles where rolname = 'postgres')) then
    raise exception 'Unexpected automatic RLS function';
  end if;
  if not exists (select 1 from pg_event_trigger where evtname = 'ensure_rls'
    and evtfoid = 'public.rls_auto_enable()'::regprocedure and evtenabled in ('O', 'A')) then
    raise exception 'Automatic RLS event trigger missing or disabled';
  end if;
end;
$$;

-- No application or server consumer uses this legacy view. Keep its financial
-- projection for internal compatibility, but remove identity/membership joins
-- and all client grants. No grants or policies on the private base tables.
create or replace view public.finance_published_fundamentals
with (security_barrier = true, security_invoker = true) as
select s.snapshot_id, s.corp_code, s.issuer_name, s.market, s.symbol, s.issue_as_of,
  s.evaluation_date, s.formula_version, s.coverage, s.sector,
  s.issuer_market_cap::text as issuer_market_cap, s.metrics, s.calculated_at, s.published_at
from public.finance_fundamental_snapshots s
where s.publication_state = 'published' and s.published_at <= statement_timestamp();

revoke all privileges on public.finance_published_fundamentals from public, anon, authenticated, service_role;
-- Table-level REVOKE does not remove an unexpected column-level grant.
do $$
declare col record;
begin
  for col in select attname from pg_attribute
    where attrelid = 'public.finance_published_fundamentals'::regclass and attnum > 0 and not attisdropped
  loop
    execute format('revoke all privileges (%I) on public.finance_published_fundamentals from public, anon, authenticated, service_role', col.attname);
  end loop;
end;
$$;

-- Event triggers invoke their function internally. The owner retains EXECUTE;
-- neither API users nor the application service role need a direct call.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated, service_role;

-- Catch inherited privileges as well as direct ACL entries. Abort atomically
-- rather than silently changing unrelated role memberships.
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if has_table_privilege(r, 'public.finance_published_fundamentals', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_any_column_privilege(r, 'public.finance_published_fundamentals', 'SELECT,INSERT,UPDATE,REFERENCES')
      or has_function_privilege(r, 'public.rls_auto_enable()', 'EXECUTE') then
      raise exception 'Unexpected inherited access for %', r;
    end if;
  end loop;
end;
$$;
commit;
