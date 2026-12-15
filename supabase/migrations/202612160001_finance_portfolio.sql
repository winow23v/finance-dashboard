-- Member portfolio ledgers: accounts, trades and virtual top-ups.
-- PREPARED ONLY. Do not apply to production without explicit approval. Rollback: ops/supabase/portfolio/rollback-202612160001.sql
-- Server-only like every finance table: RLS on, no client grants, restrictive deny policy for anon/authenticated,
-- service_role reads and writes through functions. Existing tables, rows and policies are not touched.
-- Every write locks its account row and checks the resulting ledger in the same transaction, so two devices can neither
-- spend the same cash nor sell the same shares twice. Browser records are never imported.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $$
begin
  if to_regclass('public.finance_members') is null then
    raise exception 'Apply the earlier finance migrations first';
  end if;
  if to_regclass('public.finance_portfolio_accounts') is not null then
    raise exception 'finance_portfolio_accounts already exists';
  end if;
end;
$$;

-- One active account per member and kind. A reset closes the account and opens a new one; nothing is erased.
create table public.finance_portfolio_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.finance_members(user_id) on delete cascade,
  kind text not null check (kind in ('real', 'paper')),
  base_currency text not null default 'KRW' check (base_currency = 'KRW'),
  status text not null default 'active' check (status in ('active', 'closed')),
  revision integer not null default 1 check (revision > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  check ((status = 'closed') = (closed_at is not null))
);
create unique index finance_portfolio_accounts_active on public.finance_portfolio_accounts (user_id, kind) where status = 'active';
create index finance_portfolio_accounts_user on public.finance_portfolio_accounts (user_id);

-- A removed trade keeps its row (deleted_at), so a repeated request cannot record it again.
create table public.finance_portfolio_transactions (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  account_id uuid not null references public.finance_portfolio_accounts(id) on delete cascade,
  request_id uuid not null,
  market text not null check (market in ('KR', 'US')),
  exchange text not null check (exchange ~ '^[A-Z0-9_-]{1,24}$'),
  symbol text not null check (symbol ~ '^[A-Z0-9._-]{1,32}$'),
  name text check (char_length(name) between 1 and 120),
  side text not null check (side in ('buy', 'sell')),
  trade_date date not null check (trade_date >= date '1990-01-01'),
  quantity numeric(20, 8) not null check (quantity > 0 and quantity <= 1000000000),
  price numeric(20, 8) not null check (price >= 0 and price <= 1000000000),
  currency text not null,
  fee numeric(20, 8) not null default 0 check (fee >= 0 and fee <= 1000000000),
  tax numeric(20, 8) not null default 0 check (tax >= 0 and tax <= 1000000000),
  -- KRW per USD used for this trade, with the publication it came from. Never replaced by a newer rate.
  fx_rate numeric(20, 8) check (fx_rate > 0),
  fx_date date,
  fx_source text check (char_length(fx_source) between 1 and 60),
  memo text check (char_length(memo) between 1 and 120),
  tags jsonb not null default '[]'::jsonb check (jsonb_typeof(tags) = 'array' and jsonb_array_length(tags) <= 8 and pg_column_size(tags) <= 2048),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (account_id, request_id),
  check ((market = 'KR' and currency = 'KRW') or (market = 'US' and currency = 'USD')),
  check (num_nulls(fx_rate, fx_date, fx_source) in (0, 3)),
  check (currency = 'USD' or fx_rate is null),
  check (fx_date <= trade_date)
);
create index finance_portfolio_transactions_live on public.finance_portfolio_transactions (account_id, trade_date) where deleted_at is null;

-- Virtual money only: the principal of a practice account is the sum of these rows.
create table public.finance_portfolio_cash_ledger (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  account_id uuid not null references public.finance_portfolio_accounts(id) on delete cascade,
  request_id uuid not null,
  kind text not null check (kind in ('initial_topup', 'topup')),
  amount numeric(20, 0) not null check (amount in (100000, 300000, 500000, 1000000, 5000000, 10000000)),
  currency text not null default 'KRW' check (currency = 'KRW'),
  value_date date not null,
  created_at timestamptz not null default now(),
  unique (account_id, request_id)
);

alter table public.finance_portfolio_accounts enable row level security;
alter table public.finance_portfolio_transactions enable row level security;
alter table public.finance_portfolio_cash_ledger enable row level security;
revoke all on table public.finance_portfolio_accounts, public.finance_portfolio_transactions, public.finance_portfolio_cash_ledger
  from public, anon, authenticated, service_role;
revoke all on sequence public.finance_portfolio_transactions_seq_seq, public.finance_portfolio_cash_ledger_seq_seq
  from public, anon, authenticated, service_role;
grant select, insert, update on table public.finance_portfolio_accounts to service_role;
grant select, insert, update on table public.finance_portfolio_transactions to service_role;
grant select, insert on table public.finance_portfolio_cash_ledger to service_role;
create policy deny_direct_client_access on public.finance_portfolio_accounts as restrictive for all to anon, authenticated using (false) with check (false);
create policy deny_direct_client_access on public.finance_portfolio_transactions as restrictive for all to anon, authenticated using (false) with check (false);
create policy deny_direct_client_access on public.finance_portfolio_cash_ledger as restrictive for all to anon, authenticated using (false) with check (false);

-- One account with its live trades (by day, buys first, then entry order) and its top-ups.
create function public.finance_portfolio_state(target uuid)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select jsonb_build_object('id', a.id, 'kind', a.kind, 'baseCurrency', a.base_currency, 'status', a.status, 'revision', a.revision,
    'createdAt', a.created_at, 'updatedAt', a.updated_at,
    'transactions', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'market', t.market, 'exchange', t.exchange, 'symbol', t.symbol,
      'name', t.name, 'side', t.side, 'date', t.trade_date, 'quantity', t.quantity, 'price', t.price, 'currency', t.currency, 'fee', t.fee, 'tax', t.tax,
      'fxRate', t.fx_rate, 'fxDate', t.fx_date, 'fxSource', t.fx_source, 'memo', t.memo, 'tags', t.tags, 'createdAt', t.created_at, 'updatedAt', t.updated_at)
      order by t.trade_date, t.side = 'sell', t.seq)
      from public.finance_portfolio_transactions t where t.account_id = a.id and t.deleted_at is null), '[]'::jsonb),
    'cash', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'amount', c.amount, 'currency', c.currency,
      'date', c.value_date, 'createdAt', c.created_at) order by c.seq)
      from public.finance_portfolio_cash_ledger c where c.account_id = a.id), '[]'::jsonb))
  from public.finance_portfolio_accounts a where a.id = target;
$$;

-- Both active accounts of a member, opened empty on first use. A new paper account holds no money.
create function public.finance_portfolio_read(member_id uuid)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare real_id uuid; paper_id uuid;
begin
  insert into public.finance_portfolio_accounts (user_id, kind) values (member_id, 'real'), (member_id, 'paper')
  on conflict (user_id, kind) where status = 'active' do nothing;
  select id into real_id from public.finance_portfolio_accounts where user_id = member_id and kind = 'real' and status = 'active';
  select id into paper_id from public.finance_portfolio_accounts where user_id = member_id and kind = 'paper' and status = 'active';
  return jsonb_build_object('real', public.finance_portfolio_state(real_id), 'paper', public.finance_portfolio_state(paper_id));
end;
$$;

-- Shares of one stock held at the end of every day it was traded, as {"YYYY-MM-DD": shares}.
create function public.finance_portfolio_held(target uuid, stock_market text, stock_exchange text, stock_symbol text)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(to_char(d.day, 'YYYY-MM-DD'), d.held), '{}'::jsonb)
  from (select t.trade_date as day, sum(sum(case when t.side = 'buy' then t.quantity else -t.quantity end)) over (order by t.trade_date) as held
    from public.finance_portfolio_transactions t
    where t.account_id = target and t.deleted_at is null and t.market = stock_market and t.exchange = stock_exchange and t.symbol = stock_symbol
    group by t.trade_date) d;
$$;

-- The first day whose balance is short, and shorter than it was before the change. Days are compared one by one, so a
-- short left by a removed record never covers for a new one on another day.
create function public.finance_portfolio_newly_short(before jsonb, after jsonb)
returns date
language sql immutable security invoker
set search_path = ''
as $$
  with days as (
    select e.key as day, e.value::numeric as was, null::numeric as now from jsonb_each_text(before) e
    union all
    select e.key, null::numeric, e.value::numeric from jsonb_each_text(after) e),
  merged as (select d.day, max(d.was) as was, max(d.now) as now from days d group by d.day),
  -- A day without a row carries the balance of the day before it.
  grouped as (select m.*, count(m.was) over (order by m.day) as was_group, count(m.now) over (order by m.day) as now_group from merged m),
  filled as (select g.day, coalesce(max(g.was) over (partition by g.was_group), 0) as was,
    coalesce(max(g.now) over (partition by g.now_group), 0) as now from grouped g)
  select f.day::date from filled f where f.now < least(f.was, 0) order by f.day limit 1;
$$;

-- The first day a practice account's cash would end below zero; null when it never does. A top-up counts from its own day.
create function public.finance_portfolio_cash_shortfall(target uuid)
returns date
language sql stable security invoker
set search_path = ''
as $$
  select b.day
  from (select f.day, sum(sum(f.amount)) over (order by f.day) as balance
    from (select c.value_date as day, c.amount from public.finance_portfolio_cash_ledger c where c.account_id = target
      union all
      select t.trade_date, (case when t.side = 'buy' then -(t.quantity * t.price + t.fee + t.tax) else t.quantity * t.price - t.fee - t.tax end)
        * case when t.currency = 'KRW' then 1 else t.fx_rate end
      from public.finance_portfolio_transactions t where t.account_id = target and t.deleted_at is null) f
    group by f.day) b
  where b.balance < -0.5
  order by b.day limit 1;
$$;

-- Creates, changes or removes one trade. Refusals are returned as {"error": code} and leave no trace.
create function public.finance_portfolio_trade(member_id uuid, account uuid, action text, target uuid, expected integer, request uuid, trade jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  owned public.finance_portfolio_accounts;
  previous public.finance_portfolio_transactions;
  next_row public.finance_portfolio_transactions;
  today date := (now() at time zone 'Asia/Seoul')::date;
  before_old jsonb := '{}';
  before_new jsonb := '{}';
  low_day date;
  short_day date;
  refusal jsonb;
begin
  if action is null or action not in ('create', 'update', 'delete') then
    return jsonb_build_object('error', 'INVALID_TRADE');
  end if;
  select * into owned from public.finance_portfolio_accounts a where a.id = account and a.user_id = member_id for update;
  if not found then
    return jsonb_build_object('error', 'ACCOUNT_NOT_FOUND');
  end if;

  if action <> 'delete' then
    begin
      next_row.account_id := account;
      next_row.market := trade ->> 'market';
      next_row.exchange := trade ->> 'exchange';
      next_row.symbol := trade ->> 'symbol';
      next_row.name := nullif(trade ->> 'name', '');
      next_row.side := trade ->> 'side';
      next_row.trade_date := (trade ->> 'date')::date;
      next_row.quantity := (trade ->> 'quantity')::numeric(20, 8);
      next_row.price := (trade ->> 'price')::numeric(20, 8);
      next_row.currency := trade ->> 'currency';
      next_row.fee := coalesce((trade ->> 'fee')::numeric(20, 8), 0);
      next_row.tax := coalesce((trade ->> 'tax')::numeric(20, 8), 0);
      next_row.fx_rate := (trade ->> 'fxRate')::numeric(20, 8);
      next_row.fx_date := (trade ->> 'fxDate')::date;
      next_row.fx_source := trade ->> 'fxSource';
      next_row.memo := nullif(trade ->> 'memo', '');
      next_row.tags := coalesce(trade -> 'tags', '[]'::jsonb);
    exception when data_exception then
      return jsonb_build_object('error', 'INVALID_TRADE');
    end;
    if next_row.market is null or next_row.side is null or next_row.trade_date is null or next_row.quantity is null or next_row.price is null then
      return jsonb_build_object('error', 'INVALID_TRADE');
    end if;
  end if;

  if owned.status <> 'active' then
    return jsonb_build_object('error', 'ACCOUNT_CLOSED');
  end if;
  if action = 'create' then
    if request is null then
      return jsonb_build_object('error', 'INVALID_TRADE');
    end if;
    -- A repeat of a request that already arrived records nothing more, even if that trade was removed since.
    select * into previous from public.finance_portfolio_transactions t where t.account_id = account and t.request_id = request;
    if found then
      if (previous.market, previous.exchange, previous.symbol, previous.side, previous.trade_date, previous.quantity, previous.price, previous.fee, previous.tax)
        is distinct from (next_row.market, next_row.exchange, next_row.symbol, next_row.side, next_row.trade_date, next_row.quantity, next_row.price, next_row.fee, next_row.tax) then
        return jsonb_build_object('error', 'REQUEST_REUSED');
      end if;
      return jsonb_build_object('account', public.finance_portfolio_state(account));
    end if;
  end if;

  if action <> 'create' then
    select * into previous from public.finance_portfolio_transactions t where t.account_id = account and t.id = target;
    if not found then
      return jsonb_build_object('error', 'TRADE_NOT_FOUND');
    end if;
    if previous.deleted_at is not null then
      if action = 'delete' then
        return jsonb_build_object('account', public.finance_portfolio_state(account));
      end if;
      return jsonb_build_object('error', 'TRADE_NOT_FOUND');
    end if;
    if expected is distinct from owned.revision then
      return jsonb_build_object('error', 'REVISION_CONFLICT');
    end if;
  end if;

  if action <> 'delete' then
    if next_row.trade_date > today then
      return jsonb_build_object('error', 'FUTURE_DATE');
    end if;
    -- The rate already recorded for this day stays.
    if action = 'update' and next_row.currency = 'USD' and previous.currency = 'USD' and previous.trade_date = next_row.trade_date
      and previous.fx_rate is not null then
      next_row.fx_rate := previous.fx_rate;
      next_row.fx_date := previous.fx_date;
      next_row.fx_source := previous.fx_source;
    end if;
    if owned.kind = 'paper' then
      if next_row.price <= 0 then
        return jsonb_build_object('error', 'INVALID_TRADE');
      end if;
      if next_row.currency = 'USD' and next_row.fx_rate is null then
        return jsonb_build_object('error', 'FX_UNAVAILABLE');
      end if;
    end if;
    if action = 'create' and (select count(*) from public.finance_portfolio_transactions t where t.account_id = account) >= 5000 then
      return jsonb_build_object('error', 'TRADE_LIMIT');
    end if;
    before_new := public.finance_portfolio_held(account, next_row.market, next_row.exchange, next_row.symbol);
  end if;
  if action <> 'create' then
    before_old := public.finance_portfolio_held(account, previous.market, previous.exchange, previous.symbol);
  end if;

  begin
    if action = 'create' then
      insert into public.finance_portfolio_transactions (account_id, request_id, market, exchange, symbol, name, side, trade_date, quantity, price,
        currency, fee, tax, fx_rate, fx_date, fx_source, memo, tags)
      values (account, request, next_row.market, next_row.exchange, next_row.symbol, next_row.name, next_row.side, next_row.trade_date,
        next_row.quantity, next_row.price, next_row.currency, next_row.fee, next_row.tax, next_row.fx_rate, next_row.fx_date, next_row.fx_source,
        next_row.memo, next_row.tags);
    elsif action = 'update' then
      update public.finance_portfolio_transactions t set market = next_row.market, exchange = next_row.exchange, symbol = next_row.symbol,
        name = next_row.name, side = next_row.side, trade_date = next_row.trade_date, quantity = next_row.quantity, price = next_row.price,
        currency = next_row.currency, fee = next_row.fee, tax = next_row.tax, fx_rate = next_row.fx_rate, fx_date = next_row.fx_date,
        fx_source = next_row.fx_source, memo = next_row.memo, tags = next_row.tags, updated_at = now()
      where t.id = target;
    else
      update public.finance_portfolio_transactions t set deleted_at = now(), updated_at = now() where t.id = target;
    end if;

    -- Shares: a practice ledger never goes short. A real ledger refuses a new or changed trade that makes it (more) short;
    -- removing a record is always allowed there, and the screen then lists what no longer adds up.
    if owned.kind = 'paper' or action <> 'delete' then
      if action <> 'delete' then
        low_day := public.finance_portfolio_newly_short(before_new,
          public.finance_portfolio_held(account, next_row.market, next_row.exchange, next_row.symbol));
        if low_day is not null then
          refusal := jsonb_build_object('error', 'OVERSELL', 'date', low_day, 'symbol', next_row.symbol);
        end if;
      end if;
      if refusal is null and action <> 'create' then
        low_day := public.finance_portfolio_newly_short(before_old,
          public.finance_portfolio_held(account, previous.market, previous.exchange, previous.symbol));
        if low_day is not null then
          refusal := jsonb_build_object('error', 'OVERSELL', 'date', low_day, 'symbol', previous.symbol);
        end if;
      end if;
    end if;
    if refusal is null and owned.kind = 'paper' then
      short_day := public.finance_portfolio_cash_shortfall(account);
      if short_day is not null then
        refusal := jsonb_build_object('error', 'INSUFFICIENT_CASH', 'date', short_day);
      end if;
    end if;
    if refusal is not null then
      raise exception using errcode = 'FP001', message = 'refused';
    end if;
  exception
    when sqlstate 'FP001' then
      return refusal;
    when check_violation or not_null_violation or numeric_value_out_of_range then
      return jsonb_build_object('error', 'INVALID_TRADE');
  end;

  update public.finance_portfolio_accounts a set revision = a.revision + 1, updated_at = now() where a.id = account;
  return jsonb_build_object('account', public.finance_portfolio_state(account));
end;
$$;

-- Adds virtual cash to a practice account. No payment of any kind exists behind it.
create function public.finance_portfolio_topup(member_id uuid, account uuid, request uuid, amount numeric)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  owned public.finance_portfolio_accounts;
  previous numeric;
  total numeric;
  entries integer;
begin
  select * into owned from public.finance_portfolio_accounts a where a.id = account and a.user_id = member_id for update;
  if not found then
    return jsonb_build_object('error', 'ACCOUNT_NOT_FOUND');
  end if;
  if owned.kind <> 'paper' then
    return jsonb_build_object('error', 'PAPER_ONLY');
  end if;
  if request is null or amount is null or amount not in (100000, 300000, 500000, 1000000, 5000000, 10000000) then
    return jsonb_build_object('error', 'INVALID_AMOUNT');
  end if;
  if owned.status <> 'active' then
    return jsonb_build_object('error', 'ACCOUNT_CLOSED');
  end if;
  select c.amount into previous from public.finance_portfolio_cash_ledger c where c.account_id = account and c.request_id = request;
  if found then
    if previous <> amount then
      return jsonb_build_object('error', 'REQUEST_REUSED');
    end if;
    return jsonb_build_object('account', public.finance_portfolio_state(account));
  end if;
  select coalesce(sum(c.amount), 0), count(*) into total, entries from public.finance_portfolio_cash_ledger c where c.account_id = account;
  if total + amount > 1000000000000 or entries >= 1000 then
    return jsonb_build_object('error', 'PRINCIPAL_LIMIT');
  end if;
  insert into public.finance_portfolio_cash_ledger (account_id, request_id, kind, amount, value_date)
  values (account, request, case when entries = 0 then 'initial_topup' else 'topup' end, amount, (now() at time zone 'Asia/Seoul')::date);
  update public.finance_portfolio_accounts a set revision = a.revision + 1, updated_at = now() where a.id = account;
  return jsonb_build_object('account', public.finance_portfolio_state(account));
end;
$$;

-- Starts a practice account over: the old one is closed (kept, never counted again) and an empty one opens.
create function public.finance_portfolio_reset(member_id uuid, account uuid, expected integer)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  owned public.finance_portfolio_accounts;
  opened uuid;
begin
  select * into owned from public.finance_portfolio_accounts a where a.id = account and a.user_id = member_id for update;
  if not found then
    return jsonb_build_object('error', 'ACCOUNT_NOT_FOUND');
  end if;
  if owned.kind <> 'paper' then
    return jsonb_build_object('error', 'PAPER_ONLY');
  end if;
  -- A repeated request finds the account already closed and returns the one that replaced it.
  if owned.status = 'closed' then
    select a.id into opened from public.finance_portfolio_accounts a where a.user_id = member_id and a.kind = 'paper' and a.status = 'active';
    return jsonb_build_object('account', public.finance_portfolio_state(opened));
  end if;
  if expected is distinct from owned.revision then
    return jsonb_build_object('error', 'REVISION_CONFLICT');
  end if;
  if not exists (select 1 from public.finance_portfolio_cash_ledger c where c.account_id = account)
    and not exists (select 1 from public.finance_portfolio_transactions t where t.account_id = account) then
    return jsonb_build_object('account', public.finance_portfolio_state(account));
  end if;
  update public.finance_portfolio_accounts a set status = 'closed', closed_at = now(), updated_at = now(), revision = a.revision + 1 where a.id = account;
  insert into public.finance_portfolio_accounts (user_id, kind) values (member_id, 'paper') returning id into opened;
  return jsonb_build_object('account', public.finance_portfolio_state(opened));
end;
$$;

revoke all on function public.finance_portfolio_state(uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_portfolio_read(uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_portfolio_held(uuid, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.finance_portfolio_newly_short(jsonb, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.finance_portfolio_cash_shortfall(uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_portfolio_trade(uuid, uuid, text, uuid, integer, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.finance_portfolio_topup(uuid, uuid, uuid, numeric) from public, anon, authenticated, service_role;
revoke all on function public.finance_portfolio_reset(uuid, uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.finance_portfolio_state(uuid) to service_role;
grant execute on function public.finance_portfolio_read(uuid) to service_role;
grant execute on function public.finance_portfolio_held(uuid, text, text, text) to service_role;
grant execute on function public.finance_portfolio_newly_short(jsonb, jsonb) to service_role;
grant execute on function public.finance_portfolio_cash_shortfall(uuid) to service_role;
grant execute on function public.finance_portfolio_trade(uuid, uuid, text, uuid, integer, uuid, jsonb) to service_role;
grant execute on function public.finance_portfolio_topup(uuid, uuid, uuid, numeric) to service_role;
grant execute on function public.finance_portfolio_reset(uuid, uuid, integer) to service_role;
commit;
