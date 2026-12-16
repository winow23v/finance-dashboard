-- Read-only checks after applying 202612210001. Every row of the first result must read ok = true.
with fn(signature) as (values
  ('public.finance_order_reserved_cash(text,uuid)'), ('public.finance_order_reserved_shares(text,uuid,text,text,text)'),
  ('public.finance_order_paper_cash(uuid)'), ('public.finance_order_paper_held(uuid,text,text,text)'),
  ('public.finance_order_json(public.finance_orders)'), ('public.finance_order_list(uuid,text,uuid)'),
  ('public.finance_order_place(uuid,text,uuid,uuid,jsonb)'), ('public.finance_order_cancel(uuid,uuid)'),
  ('public.finance_order_due(integer)'), ('public.finance_order_fill(uuid,jsonb)'),
  ('public.finance_portfolio_trade(uuid,uuid,text,uuid,integer,uuid,jsonb)'), ('public.finance_challenge_trade(uuid,uuid,uuid,jsonb)'))
select signature as check_name,
  not p.prosecdef and p.proconfig = array['search_path=""']
  and has_function_privilege('service_role', p.oid, 'execute')
  and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute') as ok
from fn join pg_proc p on p.oid = to_regprocedure(fn.signature)
union all
select 'finance_orders: RLS on', relrowsecurity from pg_class where oid = 'public.finance_orders'::regclass
union all
select 'finance_orders: restrictive deny policy', exists (select 1 from pg_policy where polrelid = 'public.finance_orders'::regclass and polname = 'deny_direct_client_access' and not polpermissive)
union all
select 'finance_orders: no client privilege', not exists (select 1 from information_schema.role_table_grants
  where table_schema = 'public' and table_name = 'finance_orders' and grantee in ('anon', 'authenticated', 'PUBLIC'))
union all
select 'finance_orders: service_role cannot delete', not has_table_privilege('service_role', 'public.finance_orders', 'delete')
union all
select 'trigger: closed orders frozen', exists (select 1 from pg_trigger where tgrelid = 'public.finance_orders'::regclass and tgname = 'finance_orders_guard' and tgenabled = 'O')
union all
select 'trigger: challenge end closes orders', exists (select 1 from pg_trigger where tgrelid = 'public.finance_challenges'::regclass and tgname = 'finance_orders_close_with_challenge' and tgenabled = 'O')
union all
select 'trigger: account reset closes orders', exists (select 1 from pg_trigger where tgrelid = 'public.finance_portfolio_accounts'::regclass and tgname = 'finance_orders_close_with_account' and tgenabled = 'O')
union all
select 'ledger function respects reservations', position('finance_order_reserved_cash' in pg_get_functiondef('public.finance_portfolio_trade(uuid,uuid,text,uuid,integer,uuid,jsonb)'::regprocedure)) > 0
union all
select 'challenge function respects reservations', position('finance_order_reserved_cash' in pg_get_functiondef('public.finance_challenge_trade(uuid,uuid,uuid,jsonb)'::regprocedure)) > 0;
-- Row counts, to compare with the backup: this migration changes none of them.
select (select count(*) from public.finance_orders) as orders,
  (select count(*) from public.finance_portfolio_accounts) as portfolio_accounts,
  (select count(*) from public.finance_portfolio_transactions) as portfolio_transactions,
  (select count(*) from public.finance_challenges) as challenges,
  (select count(*) from public.finance_challenge_trades) as challenge_trades,
  (select count(*) from public.finance_account_valuations) as valuations;
