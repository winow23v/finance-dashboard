-- Member investment journal: free-form records kept apart from every trade ledger.
-- PREPARED ONLY. Do not apply to production without explicit approval. Rollback: ops/supabase/journal/rollback-202612190001.sql
-- Server-only like every finance table: RLS on, no client grants, restrictive deny policy for anon/authenticated,
-- service_role reads and writes through functions. Existing tables, rows and policies are not touched; no trade is read
-- for anything but the ownership check of a link, and no trade, memo or tag of any ledger is changed or copied.
-- A journal entry may stand alone or point at one trade of the member (real, practice or challenge). Editing or deleting
-- an entry never touches the trade, and a trade change never touches an entry. Removed entries keep their row (deleted_at)
-- so a repeated create request cannot bring one back.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $$
begin
  if to_regclass('public.finance_members') is null or to_regclass('public.finance_portfolio_transactions') is null
    or to_regclass('public.finance_challenge_trades') is null then
    raise exception 'Apply the earlier finance migrations first';
  end if;
  if to_regclass('public.finance_journal_entries') is not null then
    raise exception 'finance_journal_entries already exists';
  end if;
end;
$$;

create table public.finance_journal_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.finance_members(user_id) on delete cascade,
  request_id uuid not null,
  -- Fingerprint of what the create request carried: the same request id with other content is refused, never answered with the old entry.
  request_hash text not null check (request_hash ~ '^[0-9a-f]{32}$'),
  account_kind text not null check (account_kind in ('real', 'paper', 'challenge')),
  -- The day the note is about (not the day it was written, which is created_at).
  basis_date date not null check (basis_date >= date '1990-01-01'),
  title text check (char_length(title) between 1 and 120),
  -- Optional link. trade_id is checked against the member's own trades when it is set or changed; no foreign key, because a
  -- removed practice trade must not remove or block the note about it.
  trade_id uuid,
  market text check (market in ('KR', 'US')),
  exchange text check (exchange ~ '^[A-Z0-9_-]{1,24}$'),
  symbol text check (symbol ~ '^[A-Z0-9._-]{1,32}$'),
  stock_name text check (char_length(stock_name) between 1 and 120),
  reason text check (char_length(reason) between 1 and 2000),
  strategy text check (char_length(strategy) between 1 and 2000),
  plan text check (char_length(plan) between 1 and 2000),
  review text check (char_length(review) between 1 and 2000),
  signal_basis text check (char_length(signal_basis) between 1 and 2000),
  note text check (char_length(note) between 1 and 2000),
  tags jsonb not null default '[]'::jsonb check (jsonb_typeof(tags) = 'array' and jsonb_array_length(tags) <= 8 and pg_column_size(tags) <= 2048),
  revision integer not null default 1 check (revision > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (user_id, request_id),
  check (num_nulls(market, exchange, symbol) in (0, 3)),
  -- A simple one-line record is enough, but an empty one is not.
  check (num_nonnulls(title, reason, strategy, plan, review, signal_basis, note) > 0)
);
create index finance_journal_entries_member on public.finance_journal_entries (user_id, basis_date desc, created_at desc) where deleted_at is null;
create index finance_journal_entries_trade on public.finance_journal_entries (user_id, trade_id) where trade_id is not null and deleted_at is null;

alter table public.finance_journal_entries enable row level security;
revoke all on table public.finance_journal_entries from public, anon, authenticated, service_role;
grant select, insert, update on table public.finance_journal_entries to service_role;
create policy deny_direct_client_access on public.finance_journal_entries as restrictive for all to anon, authenticated using (false) with check (false);

create function public.finance_journal_json(target uuid)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select jsonb_build_object('id', e.id, 'accountKind', e.account_kind, 'basisDate', e.basis_date, 'title', e.title, 'tradeId', e.trade_id,
    'market', e.market, 'exchange', e.exchange, 'symbol', e.symbol, 'stockName', e.stock_name, 'reason', e.reason, 'strategy', e.strategy,
    'plan', e.plan, 'review', e.review, 'signalBasis', e.signal_basis, 'note', e.note, 'tags', e.tags, 'revision', e.revision,
    'createdAt', e.created_at, 'updatedAt', e.updated_at)
  from public.finance_journal_entries e where e.id = target;
$$;

-- Create (a repeated request returns the entry it already made) or update (needs the revision the member saw).
create function public.finance_journal_save(member_id uuid, action text, target uuid, expected integer, request uuid, entry jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  key text;
  fields text[] := array['title', 'reason', 'strategy', 'plan', 'review', 'signalBasis', 'note'];
  v_text jsonb := '{}'::jsonb;
  v_kind text;
  v_date date;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_tags jsonb;
  v_trade uuid;
  v_market text; v_exchange text; v_symbol text; v_name text;
  v_old public.finance_journal_entries;
  v_row public.finance_journal_entries;
  v_hash text;
begin
  if action not in ('create', 'update') or entry is null or jsonb_typeof(entry) <> 'object' then
    return jsonb_build_object('error', 'INVALID_ENTRY');
  end if;
  -- One writer per member at a time: the entry limit and a repeated request are decided on a settled state.
  perform pg_advisory_xact_lock(hashtextextended('finance_journal:' || member_id::text, 0));

  foreach key in array fields loop
    if entry ? key and jsonb_typeof(entry -> key) not in ('string', 'null') then
      return jsonb_build_object('error', 'INVALID_ENTRY');
    end if;
    v_text := v_text || jsonb_build_object(key, nullif(btrim(entry ->> key), ''));
  end loop;
  if exists (select 1 from jsonb_each_text(v_text) t where char_length(t.value) > case when t.key = 'title' then 120 else 2000 end) then
    return jsonb_build_object('error', 'INVALID_ENTRY');
  end if;
  if (select count(*) from jsonb_each_text(v_text) t where t.value is not null) = 0 then
    return jsonb_build_object('error', 'EMPTY_ENTRY');
  end if;

  v_kind := entry ->> 'accountKind';
  if v_kind is null or v_kind not in ('real', 'paper', 'challenge') then
    return jsonb_build_object('error', 'INVALID_ENTRY');
  end if;
  begin
    v_date := coalesce(nullif(entry ->> 'basisDate', '')::date, v_today);
  exception when others then
    return jsonb_build_object('error', 'INVALID_ENTRY');
  end;
  if v_date > v_today then
    return jsonb_build_object('error', 'FUTURE_DATE');
  end if;
  v_tags := coalesce(entry -> 'tags', '[]'::jsonb);
  if jsonb_typeof(v_tags) <> 'array' or jsonb_array_length(v_tags) > 8
    or exists (select 1 from jsonb_array_elements(v_tags) t where jsonb_typeof(t) <> 'string' or char_length(t #>> '{}') not between 1 and 20) then
    return jsonb_build_object('error', 'INVALID_ENTRY');
  end if;
  begin
    v_trade := nullif(entry ->> 'tradeId', '')::uuid;
  exception when others then
    return jsonb_build_object('error', 'INVALID_ENTRY');
  end;

  if action = 'update' then
    select * into v_old from public.finance_journal_entries e where e.id = target and e.user_id = member_id and e.deleted_at is null for update;
    if not found then
      return jsonb_build_object('error', 'ENTRY_NOT_FOUND');
    end if;
    if expected is distinct from v_old.revision then
      return jsonb_build_object('error', 'REVISION_CONFLICT');
    end if;
  else
    select * into v_old from public.finance_journal_entries e where e.user_id = member_id and e.request_id = request;
    if found then
      if v_old.deleted_at is not null then
        return jsonb_build_object('error', 'REQUEST_REUSED');
      end if;
      -- A retry of the same request returns what it made; changed content under the same id is not "saved" by answering with the old entry.
      v_hash := md5(jsonb_build_object('t', v_text, 'k', v_kind, 'd', v_date, 'g', v_tags, 'r', v_trade, 'm', nullif(entry ->> 'market', ''),
        'x', nullif(entry ->> 'exchange', ''), 's', nullif(entry ->> 'symbol', ''), 'n', nullif(btrim(entry ->> 'stockName'), ''))::text);
      if v_hash <> v_old.request_hash then
        return jsonb_build_object('error', 'REQUEST_CHANGED');
      end if;
      return jsonb_build_object('entry', public.finance_journal_json(v_old.id));
    end if;
    if (select count(*) from public.finance_journal_entries e where e.user_id = member_id and e.deleted_at is null) >= 2000 then
      return jsonb_build_object('error', 'JOURNAL_LIMIT');
    end if;
  end if;

  if v_trade is not null then
    -- A link is verified against the member's own trades; the stock is then taken from the trade, never from the request.
    -- An unchanged link of an existing entry is kept as it is, so a trade removed later does not block editing the note.
    if action = 'update' and v_old.trade_id is not distinct from v_trade and v_old.account_kind = v_kind then
      v_market := v_old.market; v_exchange := v_old.exchange; v_symbol := v_old.symbol; v_name := v_old.stock_name;
    else
      if v_kind = 'challenge' then
        select t.market, t.exchange, t.symbol, t.name into v_market, v_exchange, v_symbol, v_name
          from public.finance_challenge_trades t join public.finance_challenges c on c.id = t.challenge_id
          where t.id = v_trade and c.user_id = member_id;
      else
        select t.market, t.exchange, t.symbol, t.name into v_market, v_exchange, v_symbol, v_name
          from public.finance_portfolio_transactions t join public.finance_portfolio_accounts a on a.id = t.account_id
          where t.id = v_trade and a.user_id = member_id and a.kind = v_kind and t.deleted_at is null;
      end if;
      if not found then
        return jsonb_build_object('error', 'TRADE_NOT_FOUND');
      end if;
    end if;
  else
    -- A stock without a trade: all three parts or none.
    v_market := nullif(entry ->> 'market', ''); v_exchange := nullif(entry ->> 'exchange', ''); v_symbol := nullif(entry ->> 'symbol', '');
    v_name := nullif(btrim(entry ->> 'stockName'), '');
    if num_nulls(v_market, v_exchange, v_symbol) not in (0, 3) or (v_market is not null and v_market not in ('KR', 'US'))
      or v_exchange !~ '^[A-Z0-9_-]{1,24}$' or v_symbol !~ '^[A-Z0-9._-]{1,32}$' or char_length(v_name) > 120 then
      return jsonb_build_object('error', 'INVALID_ENTRY');
    end if;
    if v_market is null then v_name := null; end if;
  end if;

  if action = 'create' then
    v_hash := md5(jsonb_build_object('t', v_text, 'k', v_kind, 'd', v_date, 'g', v_tags, 'r', v_trade, 'm', nullif(entry ->> 'market', ''),
      'x', nullif(entry ->> 'exchange', ''), 's', nullif(entry ->> 'symbol', ''), 'n', nullif(btrim(entry ->> 'stockName'), ''))::text);
    insert into public.finance_journal_entries (user_id, request_id, request_hash, account_kind, basis_date, title, trade_id, market, exchange, symbol, stock_name,
      reason, strategy, plan, review, signal_basis, note, tags)
    values (member_id, request, v_hash, v_kind, v_date, v_text ->> 'title', v_trade, v_market, v_exchange, v_symbol, v_name,
      v_text ->> 'reason', v_text ->> 'strategy', v_text ->> 'plan', v_text ->> 'review', v_text ->> 'signalBasis', v_text ->> 'note', v_tags)
    returning * into v_row;
  else
    update public.finance_journal_entries e set account_kind = v_kind, basis_date = v_date, title = v_text ->> 'title', trade_id = v_trade,
      market = v_market, exchange = v_exchange, symbol = v_symbol, stock_name = v_name, reason = v_text ->> 'reason', strategy = v_text ->> 'strategy',
      plan = v_text ->> 'plan', review = v_text ->> 'review', signal_basis = v_text ->> 'signalBasis', note = v_text ->> 'note', tags = v_tags,
      revision = e.revision + 1, updated_at = now()
    where e.id = target returning * into v_row;
  end if;
  return jsonb_build_object('entry', public.finance_journal_json(v_row.id));
end;
$$;

-- Removing an entry only hides it; a repeated request is answered as done.
create function public.finance_journal_delete(member_id uuid, target uuid, expected integer)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare v_row public.finance_journal_entries;
begin
  select * into v_row from public.finance_journal_entries e where e.id = target and e.user_id = member_id for update;
  if not found then
    return jsonb_build_object('error', 'ENTRY_NOT_FOUND');
  end if;
  if v_row.deleted_at is not null then
    return jsonb_build_object('deleted', true);
  end if;
  if expected is distinct from v_row.revision then
    return jsonb_build_object('error', 'REVISION_CONFLICT');
  end if;
  update public.finance_journal_entries e set deleted_at = now(), updated_at = now(), revision = e.revision + 1 where e.id = target;
  return jsonb_build_object('deleted', true);
end;
$$;

-- The member's entries, newest basis date first. Filters: accountKind, symbol, tradeId, from, to, tag, q (text in any field).
create function public.finance_journal_list(member_id uuid, filter jsonb default '{}'::jsonb)
returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce((filter ->> 'limit')::integer, 50), 1), 100);
  v_offset integer := least(greatest(coalesce((filter ->> 'offset')::integer, 0), 0), 2000);
  v_q text := nullif(btrim(filter ->> 'q'), '');
  v_pattern text;
  v_result jsonb;
begin
  if v_q is not null then
    v_pattern := '%' || replace(replace(replace(lower(left(v_q, 100)), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;
  with hits as (
    select e.id, e.basis_date, e.created_at from public.finance_journal_entries e
    where e.user_id = member_id and e.deleted_at is null
      and (filter ->> 'accountKind' is null or e.account_kind = filter ->> 'accountKind')
      and (filter ->> 'symbol' is null or e.symbol = filter ->> 'symbol')
      and (filter ->> 'tradeId' is null or e.trade_id = (filter ->> 'tradeId')::uuid)
      and (filter ->> 'from' is null or e.basis_date >= (filter ->> 'from')::date)
      and (filter ->> 'to' is null or e.basis_date <= (filter ->> 'to')::date)
      and (filter ->> 'tag' is null or e.tags @> to_jsonb(filter ->> 'tag'))
      and (v_pattern is null or lower(concat_ws(E'\n', e.title, e.reason, e.strategy, e.plan, e.review, e.signal_basis, e.note, e.stock_name, e.symbol)) like v_pattern)
  ), page as (select h.id, h.basis_date, h.created_at from hits h order by h.basis_date desc, h.created_at desc, h.id limit v_limit offset v_offset)
  select jsonb_build_object(
    'entries', coalesce((select jsonb_agg(public.finance_journal_json(p.id) order by p.basis_date desc, p.created_at desc, p.id) from page p), '[]'::jsonb),
    'total', (select count(*) from hits), 'hasMore', v_offset + v_limit < (select count(*) from hits)) into v_result;
  return v_result;
end;
$$;

revoke all on function public.finance_journal_json(uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_journal_save(uuid, text, uuid, integer, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.finance_journal_delete(uuid, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.finance_journal_list(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.finance_journal_json(uuid) to service_role;
grant execute on function public.finance_journal_save(uuid, text, uuid, integer, uuid, jsonb) to service_role;
grant execute on function public.finance_journal_delete(uuid, uuid, integer) to service_role;
grant execute on function public.finance_journal_list(uuid, jsonb) to service_role;
commit;
