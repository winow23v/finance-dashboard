-- SEC-HOTFIX-02. States the existing server-only design as explicit policies. No grant, ACL or RLS flag changes.
-- DO NOT APPLY to production while earlier versions are missing from migration history (apply after 202612020001 is recorded).
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $$
declare t text;
begin
  foreach t in array array['finance_annual_accounts', 'finance_annual_filings', 'finance_fundamental_snapshots',
    'finance_instruments', 'finance_issuers', 'finance_member_watchlist', 'finance_members']
  loop
    if not (select relrowsecurity from pg_class where oid = format('public.%I', t)::regclass) then
      raise exception 'RLS is not enabled on %', t;
    end if;
    -- Any existing policy means the server-only design changed: stop instead of overriding it.
    if exists (select 1 from pg_policy where polrelid = format('public.%I', t)::regclass) then
      raise exception 'Unexpected existing policy on %', t;
    end if;
    execute format('create policy deny_direct_client_access on public.%I as restrictive for all to anon, authenticated using (false) with check (false)', t);
  end loop;
end;
$$;
commit;
