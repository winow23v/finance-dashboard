-- Personal watchlist workspace (groups, group membership and order, private notes) for cross-device sync.
-- PREPARED ONLY. Do not apply to production without explicit approval. Rollback: ops/supabase/workspace/rollback-202612100001.sql
-- Server-only like every finance table: RLS on, no client grants, restrictive deny policy for anon/authenticated,
-- service_role reads and writes through two functions. Existing tables, rows and policies are not touched.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $$
begin
  if to_regclass('public.finance_members') is null or to_regclass('public.finance_member_watchlist') is null then
    raise exception 'Apply the earlier finance migrations first';
  end if;
  if to_regclass('public.finance_member_workspace') is not null then
    raise exception 'finance_member_workspace already exists';
  end if;
end;
$$;

-- One versioned JSON document per member (the same shape the browser stores). revision gives optimistic concurrency.
create table public.finance_member_workspace (
  user_id uuid primary key references public.finance_members(user_id) on delete cascade,
  document jsonb not null,
  revision integer not null default 1 check (revision > 0),
  updated_at timestamptz not null default now(),
  check (jsonb_typeof(document) = 'object' and document ->> 'version' = '1' and jsonb_typeof(document -> 'groups') = 'array'),
  check (pg_column_size(document) <= 262144)
);

alter table public.finance_member_workspace enable row level security;
revoke all on table public.finance_member_workspace from public, anon, authenticated, service_role;
grant select, insert, update on table public.finance_member_workspace to service_role;
create policy deny_direct_client_access on public.finance_member_workspace as restrictive for all to anon, authenticated using (false) with check (false);

create function public.finance_read_workspace(member_id uuid)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select jsonb_build_object('document', document, 'revision', revision, 'updatedAt', updated_at)
  from public.finance_member_workspace where user_id = member_id;
$$;

-- Writes only when the caller saw the current revision (expected = 0 creates the first row). Returns the new revision,
-- or null when another device saved first; the server then answers 409 and the client re-reads.
create function public.finance_write_workspace(member_id uuid, expected integer, next_document jsonb)
returns integer
language plpgsql security invoker
set search_path = ''
as $$
declare saved integer;
begin
  if expected = 0 then
    insert into public.finance_member_workspace (user_id, document) values (member_id, next_document)
    on conflict (user_id) do nothing returning revision into saved;
  else
    update public.finance_member_workspace set document = next_document, revision = revision + 1, updated_at = now()
    where user_id = member_id and revision = expected returning revision into saved;
  end if;
  return saved;
end;
$$;

revoke all on function public.finance_read_workspace(uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_write_workspace(uuid, integer, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.finance_read_workspace(uuid) to service_role;
grant execute on function public.finance_write_workspace(uuid, integer, jsonb) to service_role;

-- The watchlist's own added date, for the workspace "등록일" (existing rows keep their recorded created_at).
create function public.finance_read_watchlist_dates(member_id uuid)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('market', market, 'symbol', symbol, 'createdAt', created_at) order by created_at), '[]'::jsonb)
  from public.finance_member_watchlist where user_id = member_id;
$$;
revoke all on function public.finance_read_watchlist_dates(uuid) from public, anon, authenticated, service_role;
grant execute on function public.finance_read_watchlist_dates(uuid) to service_role;
commit;
