-- Per-member consent for usage statistics (Google Analytics): current choice plus an append-only history.
-- PREPARED ONLY. Do not apply to production without explicit approval. Rollback: ops/supabase/consent/rollback-202612150001.sql
-- Server-only like every finance table: RLS on, no client grants, restrictive deny policy for anon/authenticated,
-- service_role reads and writes through two functions. Existing tables, rows and policies are not touched.
-- A member with no row has not answered yet. No name, e-mail, holding or amount is stored here.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $$
begin
  if to_regclass('public.finance_members') is null then
    raise exception 'Apply the earlier finance migrations first';
  end if;
  if to_regclass('public.finance_member_analytics_consent') is not null then
    raise exception 'finance_member_analytics_consent already exists';
  end if;
end;
$$;

create table public.finance_member_analytics_consent (
  user_id uuid primary key references public.finance_members(user_id) on delete cascade,
  analytics_consent boolean not null,
  policy_version text not null check (policy_version ~ '^\d{4}-\d{2}-\d{2}$'),
  consent_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.finance_member_analytics_consent_history (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.finance_members(user_id) on delete cascade,
  analytics_consent boolean not null,
  policy_version text not null check (policy_version ~ '^\d{4}-\d{2}-\d{2}$'),
  recorded_at timestamptz not null default now()
);
create index finance_member_analytics_consent_history_user on public.finance_member_analytics_consent_history (user_id);

alter table public.finance_member_analytics_consent enable row level security;
alter table public.finance_member_analytics_consent_history enable row level security;
revoke all on table public.finance_member_analytics_consent from public, anon, authenticated, service_role;
revoke all on table public.finance_member_analytics_consent_history from public, anon, authenticated, service_role;
grant select, insert, update on table public.finance_member_analytics_consent to service_role;
grant select, insert on table public.finance_member_analytics_consent_history to service_role;
create policy deny_direct_client_access on public.finance_member_analytics_consent as restrictive for all to anon, authenticated using (false) with check (false);
create policy deny_direct_client_access on public.finance_member_analytics_consent_history as restrictive for all to anon, authenticated using (false) with check (false);

create function public.finance_read_analytics_consent(member_id uuid)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select jsonb_build_object('granted', analytics_consent, 'policyVersion', policy_version, 'consentAt', consent_at, 'updatedAt', updated_at)
  from public.finance_member_analytics_consent where user_id = member_id;
$$;

-- Saves the choice and records it in the history when it (or the policy version shown) changed. consent_at is the time
-- of the current choice; repeating the same answer leaves it as it was.
create function public.finance_write_analytics_consent(member_id uuid, granted boolean, version text)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare changed integer;
begin
  insert into public.finance_member_analytics_consent as current (user_id, analytics_consent, policy_version)
  values (member_id, granted, version)
  on conflict (user_id) do update set analytics_consent = excluded.analytics_consent, policy_version = excluded.policy_version,
    consent_at = now(), updated_at = now()
  where current.analytics_consent is distinct from excluded.analytics_consent
    or current.policy_version is distinct from excluded.policy_version;
  get diagnostics changed = row_count;
  if changed > 0 then
    insert into public.finance_member_analytics_consent_history (user_id, analytics_consent, policy_version)
    values (member_id, granted, version);
  end if;
  return public.finance_read_analytics_consent(member_id);
end;
$$;

revoke all on function public.finance_read_analytics_consent(uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_write_analytics_consent(uuid, boolean, text) from public, anon, authenticated, service_role;
grant execute on function public.finance_read_analytics_consent(uuid) to service_role;
grant execute on function public.finance_write_analytics_consent(uuid, boolean, text) to service_role;
commit;
