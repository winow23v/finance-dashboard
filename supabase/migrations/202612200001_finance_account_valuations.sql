-- Daily valuation records of member accounts: real, practice and challenge, each on its own.
-- PREPARED ONLY. Do not apply to production without explicit approval. Rollback: ops/supabase/valuation/rollback-202612200001.sql
-- Server-only like every finance table: RLS on, no client grants, restrictive deny policy for anon/authenticated,
-- service_role reads and writes through functions. Existing tables, rows, policies and functions are not touched: the
-- ledgers and challenge results are only read.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $$
begin
  if to_regclass('public.finance_members') is null or to_regclass('public.finance_portfolio_accounts') is null
    or to_regclass('public.finance_challenges') is null then
    raise exception 'Apply the earlier finance migrations first';
  end if;
  if to_regclass('public.finance_account_valuations') is not null then
    raise exception 'finance_account_valuations already exists';
  end if;
end;
$$;

create table public.finance_account_valuations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.finance_members(user_id) on delete cascade,
  account_kind text not null check (account_kind in ('real', 'paper', 'challenge')),
  portfolio_account_id uuid references public.finance_portfolio_accounts(id) on delete cascade,
  challenge_id uuid references public.finance_challenges(id) on delete cascade,
  valuation_date date not null check (valuation_date >= date '2026-01-01'),
  -- complete: every figure needed for a return is present. partial: something cannot be valued. pending: waiting for data.
  status text not null check (status in ('complete', 'partial', 'pending')),
  reason text check (reason ~ '^[A-Z_]{1,40}$'),
  total_krw numeric(28, 2),
  stock_value_krw numeric(28, 2) check (stock_value_krw >= 0),
  -- Null for the real account, which has no cash ledger.
  cash_krw numeric(28, 2),
  -- External money in minus out, cumulative up to and including the valuation date. Top-ups are flows, never profit.
  net_flow_krw numeric(28, 2),
  realized_krw numeric(28, 2),
  unrealized_krw numeric(28, 2),
  fx_rate numeric(20, 8) check (fx_rate > 0),
  fx_date date check (fx_date <= valuation_date),
  -- Per holding: market, symbol, quantity, close, the trading day of that close and its source.
  prices jsonb not null default '[]'::jsonb check (jsonb_typeof(prices) = 'array' and pg_column_size(prices) <= 262144),
  -- Fingerprint of the ledger entries in force on the valuation date. An edit of an older trade changes it.
  ledger_hash text not null check (ledger_hash ~ '^[0-9a-f]{64}$'),
  evaluated_at timestamptz not null default now(),
  check ((account_kind = 'challenge') = (challenge_id is not null)),
  check ((account_kind <> 'challenge') = (portfolio_account_id is not null)),
  check (num_nulls(fx_rate, fx_date) in (0, 2)),
  check (status <> 'complete' or num_nulls(total_krw, stock_value_krw, net_flow_krw) = 0),
  check ((status = 'complete') = (reason is null))
);
create unique index finance_account_valuations_portfolio on public.finance_account_valuations (portfolio_account_id, valuation_date) where portfolio_account_id is not null;
create unique index finance_account_valuations_challenge on public.finance_account_valuations (challenge_id, valuation_date) where challenge_id is not null;
create index finance_account_valuations_user on public.finance_account_valuations (user_id);

alter table public.finance_account_valuations enable row level security;
revoke all on table public.finance_account_valuations from public, anon, authenticated, service_role;
grant select, insert, update on table public.finance_account_valuations to service_role;
create policy deny_direct_client_access on public.finance_account_valuations as restrictive for all to anon, authenticated using (false) with check (false);

-- One page of the accounts the daily job looks at, with their ledgers and the fingerprints already stored.
-- Portfolio: active accounts holding any record. Challenge: running ones, and ended ones for 15 more days (late closes).
create function public.finance_valuation_targets(after_id uuid default null, page_size integer default 50)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  with candidates as (
    select a.id, a.user_id, a.kind, a.revision, null::numeric as principal, null::timestamptz as started_at, null::timestamptz as ends_at
    from public.finance_portfolio_accounts a
    join public.finance_members m on m.user_id = a.user_id and m.status = 'approved'
    where a.status = 'active'
      and (exists (select 1 from public.finance_portfolio_transactions t where t.account_id = a.id)
        or exists (select 1 from public.finance_portfolio_cash_ledger l where l.account_id = a.id)
        or exists (select 1 from public.finance_account_valuations v where v.portfolio_account_id = a.id))
    union all
    select c.id, c.user_id, 'challenge', c.revision, c.principal, c.started_at, coalesce(c.abandoned_at, c.ends_at)
    from public.finance_challenges c
    join public.finance_members m on m.user_id = c.user_id and m.status = 'approved'
    where coalesce(c.abandoned_at, c.ends_at) > now() - interval '15 days'
  ), page as (
    select * from candidates x where after_id is null or x.id > after_id order by x.id limit least(greatest(page_size, 1), 200)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'accountId', p.id, 'userId', p.user_id, 'kind', p.kind, 'revision', p.revision,
    'principal', p.principal, 'startedAt', p.started_at, 'endsAt', p.ends_at,
    'trades', case when p.kind = 'challenge' then coalesce((select jsonb_agg(jsonb_build_object('market', t.market, 'exchange', t.exchange, 'symbol', t.symbol,
        'side', t.side, 'quantity', t.quantity, 'amountKrw', t.amount_krw, 'executedAt', t.executed_at) order by t.seq)
        from public.finance_challenge_trades t where t.challenge_id = p.id), '[]'::jsonb)
      else coalesce((select jsonb_agg(jsonb_build_object('market', t.market, 'exchange', t.exchange, 'symbol', t.symbol, 'side', t.side, 'date', t.trade_date,
        'quantity', t.quantity, 'price', t.price, 'fee', t.fee, 'tax', t.tax, 'fxRate', t.fx_rate) order by t.trade_date, t.side = 'sell', t.seq)
        from public.finance_portfolio_transactions t where t.account_id = p.id and t.deleted_at is null), '[]'::jsonb) end,
    'cash', coalesce((select jsonb_agg(jsonb_build_object('amount', l.amount, 'date', l.value_date) order by l.seq)
        from public.finance_portfolio_cash_ledger l where l.account_id = p.id), '[]'::jsonb),
    'saved', coalesce((select jsonb_agg(jsonb_build_object('date', v.valuation_date, 'status', v.status, 'reason', v.reason, 'hash', v.ledger_hash) order by v.valuation_date)
        from public.finance_account_valuations v where v.portfolio_account_id = p.id or v.challenge_id = p.id), '[]'::jsonb)
  ) order by p.id), '[]'::jsonb)
  from page p;
$$;

-- Stores valuation days of one account. The account row is locked and its revision must still be the one the figures
-- were calculated from, so a trade recorded in between is never paired with a stale valuation. One row per day.
create function public.finance_valuation_save(member_id uuid, kind text, target uuid, expected integer, entries jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  current_revision integer;
  stored integer;
begin
  if kind is null or kind not in ('real', 'paper', 'challenge') or entries is null or jsonb_typeof(entries) <> 'array' or jsonb_array_length(entries) > 100 then
    return jsonb_build_object('error', 'INVALID_VALUATION');
  end if;
  if kind = 'challenge' then
    select c.revision into current_revision from public.finance_challenges c where c.id = target and c.user_id = member_id for share;
  else
    select a.revision into current_revision from public.finance_portfolio_accounts a
      where a.id = target and a.user_id = member_id and a.kind = finance_valuation_save.kind and a.status = 'active' for share;
  end if;
  if not found then
    return jsonb_build_object('error', 'ACCOUNT_NOT_FOUND');
  end if;
  if expected is distinct from current_revision then
    return jsonb_build_object('error', 'REVISION_CONFLICT');
  end if;

  begin
    if exists (select 1 from jsonb_array_elements(entries) e where (e ->> 'date')::date > (now() at time zone 'Asia/Seoul')::date) then
      return jsonb_build_object('error', 'INVALID_VALUATION');
    end if;
    if kind = 'challenge' then
      insert into public.finance_account_valuations as v (user_id, account_kind, challenge_id, valuation_date, status, reason,
        total_krw, stock_value_krw, cash_krw, net_flow_krw, realized_krw, unrealized_krw, fx_rate, fx_date, prices, ledger_hash)
      select member_id, kind, target, (e ->> 'date')::date, e ->> 'status', e ->> 'reason',
        (e ->> 'total')::numeric, (e ->> 'stockValue')::numeric, (e ->> 'cash')::numeric, (e ->> 'netFlow')::numeric,
        (e ->> 'realized')::numeric, (e ->> 'unrealized')::numeric, (e ->> 'fxRate')::numeric, (e ->> 'fxDate')::date,
        coalesce(e -> 'prices', '[]'::jsonb), e ->> 'hash'
      from jsonb_array_elements(entries) e
      on conflict (challenge_id, valuation_date) where challenge_id is not null do update set
        status = excluded.status, reason = excluded.reason, total_krw = excluded.total_krw, stock_value_krw = excluded.stock_value_krw,
        cash_krw = excluded.cash_krw, net_flow_krw = excluded.net_flow_krw, realized_krw = excluded.realized_krw, unrealized_krw = excluded.unrealized_krw,
        fx_rate = excluded.fx_rate, fx_date = excluded.fx_date, prices = excluded.prices, ledger_hash = excluded.ledger_hash, evaluated_at = now()
      -- A finished day is final until the ledger behind it changes: a retry or a second worker rewrites nothing.
      where v.status <> 'complete' or v.ledger_hash <> excluded.ledger_hash;
    else
      insert into public.finance_account_valuations as v (user_id, account_kind, portfolio_account_id, valuation_date, status, reason,
        total_krw, stock_value_krw, cash_krw, net_flow_krw, realized_krw, unrealized_krw, fx_rate, fx_date, prices, ledger_hash)
      select member_id, kind, target, (e ->> 'date')::date, e ->> 'status', e ->> 'reason',
        (e ->> 'total')::numeric, (e ->> 'stockValue')::numeric, (e ->> 'cash')::numeric, (e ->> 'netFlow')::numeric,
        (e ->> 'realized')::numeric, (e ->> 'unrealized')::numeric, (e ->> 'fxRate')::numeric, (e ->> 'fxDate')::date,
        coalesce(e -> 'prices', '[]'::jsonb), e ->> 'hash'
      from jsonb_array_elements(entries) e
      on conflict (portfolio_account_id, valuation_date) where portfolio_account_id is not null do update set
        status = excluded.status, reason = excluded.reason, total_krw = excluded.total_krw, stock_value_krw = excluded.stock_value_krw,
        cash_krw = excluded.cash_krw, net_flow_krw = excluded.net_flow_krw, realized_krw = excluded.realized_krw, unrealized_krw = excluded.unrealized_krw,
        fx_rate = excluded.fx_rate, fx_date = excluded.fx_date, prices = excluded.prices, ledger_hash = excluded.ledger_hash, evaluated_at = now()
      where v.status <> 'complete' or v.ledger_hash <> excluded.ledger_hash;
    end if;
    get diagnostics stored = row_count;
  exception when data_exception or check_violation or not_null_violation or cardinality_violation then
    return jsonb_build_object('error', 'INVALID_VALUATION');
  end;
  return jsonb_build_object('saved', stored);
end;
$$;

-- The member's own series of one account. Real and practice: the active account of that kind; a challenge by its id.
create function public.finance_valuation_read(member_id uuid, kind text, target uuid default null)
returns jsonb
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  account uuid;
begin
  if kind = 'challenge' then
    select c.id into account from public.finance_challenges c where c.id = target and c.user_id = member_id;
    if not found then
      return jsonb_build_object('error', 'ACCOUNT_NOT_FOUND');
    end if;
  elsif kind in ('real', 'paper') then
    select a.id into account from public.finance_portfolio_accounts a where a.user_id = member_id and a.kind = finance_valuation_read.kind and a.status = 'active';
  else
    return jsonb_build_object('error', 'ACCOUNT_NOT_FOUND');
  end if;
  return jsonb_build_object('rows', coalesce((select jsonb_agg(jsonb_build_object('date', r.valuation_date, 'status', r.status, 'reason', r.reason,
      'total', r.total_krw, 'stockValue', r.stock_value_krw, 'cash', r.cash_krw, 'netFlow', r.net_flow_krw, 'realized', r.realized_krw,
      'unrealized', r.unrealized_krw, 'fxRate', r.fx_rate, 'fxDate', r.fx_date, 'evaluatedAt', r.evaluated_at) order by r.valuation_date)
    from (select * from public.finance_account_valuations v
      where v.user_id = member_id and (v.portfolio_account_id = account or v.challenge_id = account)
      order by v.valuation_date desc limit 800) r), '[]'::jsonb));
end;
$$;

revoke all on function public.finance_valuation_targets(uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.finance_valuation_save(uuid, text, uuid, integer, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.finance_valuation_read(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.finance_valuation_targets(uuid, integer) to service_role;
grant execute on function public.finance_valuation_save(uuid, text, uuid, integer, jsonb) to service_role;
grant execute on function public.finance_valuation_read(uuid, text, uuid) to service_role;
commit;
