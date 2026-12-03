-- Defensive only (Phase 18 creates the RPC closed): revoke an UNEXPECTED API-role or PUBLIC grant if the RPC exists. Idempotent.
set lock_timeout = '3s';
do $$
begin
  if to_regprocedure('public.finance_store_annual_filing(jsonb)') is not null then
    revoke execute on function public.finance_store_annual_filing(jsonb) from public, anon, authenticated, service_role;
  end if;
end;
$$;
select clock_timestamp();
