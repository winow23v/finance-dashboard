-- Rollback of 202612220001. It drops only what that migration created; no existing table, row or function is touched.
-- It REFUSES to run while any auto-trading account exists: those rows are the practice ledger and its history. To stop the feature
-- with accounts present, set AUTOTRADE_ENABLED off (or redeploy the previous API) and stop the accounts from the screen; leave the migration in place.
begin;
set local lock_timeout = '5s';
do $$
begin
  if to_regclass('public.finance_auto_accounts') is null then
    raise exception 'finance_auto_accounts does not exist';
  end if;
  lock table public.finance_auto_accounts in access exclusive mode;
  if exists (select 1 from public.finance_auto_accounts) then
    raise exception 'finance_auto_accounts is not empty: rollback refused (see the header of this file)';
  end if;
end;
$$;
drop function public.finance_auto_value(uuid, date, numeric, numeric);
drop function public.finance_auto_hold(uuid, text);
drop function public.finance_auto_fill(uuid, jsonb);
drop function public.finance_auto_plan(uuid, jsonb, jsonb);
drop function public.finance_auto_control(uuid, uuid, text, text);
drop function public.finance_auto_active();
drop function public.finance_auto_list(uuid);
drop function public.finance_auto_create(uuid, jsonb);
drop function public.finance_auto_json(public.finance_auto_accounts);
drop table public.finance_auto_valuations;
drop table public.finance_auto_orders;
drop table public.finance_auto_positions;
drop table public.finance_auto_accounts;
drop function public.finance_auto_valuations_guard();
drop function public.finance_auto_orders_guard();
drop function public.finance_auto_accounts_guard();
commit;
