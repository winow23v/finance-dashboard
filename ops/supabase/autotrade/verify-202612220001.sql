-- Read-only checks after applying 202612220001. Every row of the first result must read ok = true.
with fn(signature) as (values
  ('public.finance_auto_json(public.finance_auto_accounts)'), ('public.finance_auto_create(uuid,jsonb)'), ('public.finance_auto_list(uuid)'),
  ('public.finance_auto_active()'), ('public.finance_auto_control(uuid,uuid,text,text)'), ('public.finance_auto_plan(uuid,jsonb,jsonb)'),
  ('public.finance_auto_fill(uuid,jsonb)'), ('public.finance_auto_hold(uuid,text)'), ('public.finance_auto_value(uuid,date,numeric,numeric)'))
select signature as check_name,
  not p.prosecdef and p.proconfig = array['search_path=""']
  and has_function_privilege('service_role', p.oid, 'execute')
  and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute') as ok
from fn join pg_proc p on p.oid = to_regprocedure(fn.signature)
union all
select t || ': RLS on', (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass)
from unnest(array['finance_auto_accounts', 'finance_auto_positions', 'finance_auto_orders', 'finance_auto_valuations']) t
union all
select t || ': restrictive deny policy', exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass and polname = 'deny_direct_client_access' and not polpermissive)
from unnest(array['finance_auto_accounts', 'finance_auto_positions', 'finance_auto_orders', 'finance_auto_valuations']) t
union all
select t || ': no client privilege', not exists (select 1 from information_schema.role_table_grants
  where table_schema = 'public' and table_name = t and grantee in ('anon', 'authenticated', 'PUBLIC'))
from unnest(array['finance_auto_accounts', 'finance_auto_positions', 'finance_auto_orders', 'finance_auto_valuations']) t
union all
select 'accounts and orders: service_role cannot delete', not has_table_privilege('service_role', 'public.finance_auto_accounts', 'delete')
  and not has_table_privilege('service_role', 'public.finance_auto_orders', 'delete') and not has_table_privilege('service_role', 'public.finance_auto_valuations', 'update')
union all
select 'trigger: ' || tg, exists (select 1 from pg_trigger where tgname = tg and tgenabled = 'O')
from unnest(array['finance_auto_orders_guard', 'finance_auto_valuations_guard', 'finance_auto_accounts_guard']) tg
union all
select 'no account starts running by itself', not exists (select 1 from public.finance_auto_accounts where status = 'running' and started_at is null);
-- Row counts, to compare with the backup: this migration changes none of the existing tables.
select (select count(*) from public.finance_auto_accounts) as auto_accounts,
  (select count(*) from public.finance_portfolio_accounts) as portfolio_accounts,
  (select count(*) from public.finance_portfolio_transactions) as portfolio_transactions,
  (select count(*) from public.finance_challenges) as challenges,
  (select count(*) from public.finance_challenge_trades) as challenge_trades,
  (select count(*) from public.finance_orders) as orders,
  (select count(*) from public.finance_account_valuations) as valuations;
