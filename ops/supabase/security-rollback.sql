-- Restores the 2026-12-01 baseline's effective access, including its warnings.
-- Execute ONLY after separate operator approval and catalog/ACL drift review.
-- This is not an automatic down migration. Do not apply it to a later redesign.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
create or replace view public.finance_published_fundamentals
with (security_barrier = true, security_invoker = false) as
select s.snapshot_id, s.corp_code, s.issuer_name, s.market, s.symbol, s.issue_as_of,
  s.evaluation_date, s.formula_version, s.coverage, s.sector,
  s.issuer_market_cap::text as issuer_market_cap, s.metrics, s.calculated_at, s.published_at
from public.finance_fundamental_snapshots s
where s.publication_state = 'published' and s.published_at <= statement_timestamp()
  and auth.jwt()->>'role' = 'authenticated'
  and auth.jwt()->>'is_anonymous' is distinct from 'true'
  and auth.jwt() #>> '{app_metadata,provider}' = 'google'
  and exists (
    select 1 from public.finance_members m join auth.users u on u.id = m.user_id
    where m.user_id = auth.uid() and m.status = 'approved'
      and u.is_anonymous = false and u.email_confirmed_at is not null
      and coalesce(u.email, '') <> '' and u.raw_app_meta_data->>'provider' = 'google'
  );
-- Remove the explicit false option to restore the original reloptions too.
alter view public.finance_published_fundamentals reset (security_invoker);
revoke all on public.finance_published_fundamentals from public, anon, authenticated, service_role;
grant select on public.finance_published_fundamentals to authenticated;
grant execute on function public.rls_auto_enable() to public;
commit;
