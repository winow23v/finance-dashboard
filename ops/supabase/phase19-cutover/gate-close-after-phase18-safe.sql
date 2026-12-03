-- Defensive only (Phase 18 creates the RPC closed): revoke an UNEXPECTED API-role or PUBLIC grant if the RPC exists. Idempotent.
-- Usage: psql -v sec_expected=<0|1> -f gate-close-after-phase18-safe.sql
-- ONE transaction. The SHARE lock keeps a migration history row (SEC) from being committed between the stage check and the revoke;
-- if the stage is not the one the caller decided on, or the lock cannot be taken, nothing is revoked. Cutover tables only.
begin isolation level read committed;
set local lock_timeout = '3s';
lock table supabase_migrations.schema_migrations in share mode;
select set_config('phase19.sec_expected', :'sec_expected', true);
do $$
begin
  if (exists (select 1 from supabase_migrations.schema_migrations where version = '202612020001'))::int::text
     is distinct from current_setting('phase19.sec_expected') then
    raise exception 'cutover stage changed; nothing revoked';
  end if;
  if to_regprocedure('public.finance_store_annual_filing(jsonb)') is not null then
    revoke execute on function public.finance_store_annual_filing(jsonb) from public, anon, authenticated, service_role;
  end if;
end;
$$;
commit;
select clock_timestamp();
