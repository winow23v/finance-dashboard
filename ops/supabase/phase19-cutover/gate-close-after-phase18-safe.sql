-- Idempotent: revoke the migration-granted RPC only if it exists. Safe when Phase 18 rolled back.
set lock_timeout = '3s';
do $$
begin
  if to_regprocedure('public.finance_store_annual_filing(jsonb)') is not null then
    revoke execute on function public.finance_store_annual_filing(jsonb) from service_role;
  end if;
end;
$$;
select clock_timestamp();
