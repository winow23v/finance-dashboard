-- Read-only checks after applying 202612180001.
-- Expected: both functions SECURITY INVOKER (prosecdef = false), executable by postgres/service_role only.
select p.proname, pg_get_function_identity_arguments(p.oid), p.prosecdef, array(select grantee::regrole::text from aclexplode(p.proacl)) as grantees
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('finance_challenge_trade', 'finance_challenge_positions') order by 1;
-- Expected: the trade function mentions the window checks; positions mention lastBuyAt (both true).
select position('windowClose' in pg_get_functiondef('public.finance_challenge_trade(uuid,uuid,uuid,jsonb)'::regprocedure)) > 0 as trade_has_window,
  position('lastBuyAt' in pg_get_functiondef('public.finance_challenge_positions(uuid)'::regprocedure)) > 0 as positions_have_last_buy;
-- Expected: no anon/authenticated privilege on any challenge table or function (zero rows).
select table_name, grantee, privilege_type from information_schema.role_table_grants
  where table_schema = 'public' and table_name like 'finance_challenge%' and grantee in ('anon', 'authenticated', 'public');
-- Existing data untouched.
select (select count(*) from public.finance_challenges) as challenges, (select count(*) from public.finance_challenge_trades) as trades;
