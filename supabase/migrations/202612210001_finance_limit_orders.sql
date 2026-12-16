-- Simulated limit orders (v3.23) for the practice account and the investment challenge.
-- PREPARED ONLY. Do not apply to production without explicit approval. Rollback: ops/supabase/orders/rollback-202612210001.sql
-- Apply after 202612200001 and BEFORE the v3.23 API.
-- Server-only like every finance table: RLS on, no client grants, restrictive deny policy for anon/authenticated,
-- service_role works through SECURITY INVOKER functions. No existing table or row is changed. Two existing functions are
-- replaced (same signature, same privileges) so that market trades and ledger edits respect what open orders reserve.
--
-- Model: an order is not a trade. A ledger row is written only when the order fills, in the same transaction that closes
-- the order. A reservation is not stored as a balance: it is the sum over orders that are open AND not past their expiry,
-- so cancelling or expiring releases it with no second write, and cash, total assets, valuations and settlement never see it.
-- Lock order everywhere: the account (or challenge) row first, then the order row.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $$
begin
  if to_regclass('public.finance_members') is null or to_regclass('public.finance_portfolio_accounts') is null
    or to_regclass('public.finance_challenges') is null
    or to_regprocedure('public.finance_challenge_trade(uuid,uuid,uuid,jsonb)') is null
    or position('windowClose' in pg_get_functiondef(to_regprocedure('public.finance_challenge_trade(uuid,uuid,uuid,jsonb)'))) = 0 then
    raise exception 'Apply the earlier finance migrations first (through 202612180001)';
  end if;
  if to_regclass('public.finance_orders') is not null then
    raise exception 'finance_orders already exists';
  end if;
end;
$$;

-- accepted (reserved, not yet looked at by the engine) -> open (waiting for its price) -> filled | cancelled | expired | rejected.
-- A request that fails the approval checks is stored as rejected, without any reservation.
create table public.finance_orders (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  user_id uuid not null references public.finance_members(user_id) on delete cascade,
  account_kind text not null check (account_kind in ('paper', 'challenge')),
  portfolio_account_id uuid references public.finance_portfolio_accounts(id) on delete cascade,
  challenge_id uuid references public.finance_challenges(id) on delete cascade,
  request_id uuid not null,
  order_type text not null default 'limit' check (order_type = 'limit'),
  market text not null check (market in ('KR', 'US')),
  exchange text not null check (exchange ~ '^[A-Z0-9_-]{1,24}$'),
  symbol text not null check (symbol ~ '^[A-Z0-9._-]{1,32}$'),
  name text check (char_length(name) between 1 and 120),
  side text not null check (side in ('buy', 'sell')),
  quantity numeric(20, 8) not null check (quantity >= 1 and quantity <= 1000000000 and quantity = trunc(quantity)),
  -- Won prices are whole; dollar prices carry at most four decimals.
  limit_price numeric(20, 8) not null check (limit_price > 0 and limit_price <= 1000000000),
  currency text not null,
  memo text check (char_length(memo) between 1 and 120),
  status text not null check (status in ('accepted', 'open', 'filled', 'cancelled', 'expired', 'rejected')),
  -- Why it ended without a fill (closed orders).
  reason text check (reason ~ '^[A-Z_]{1,40}$'),
  -- Why an order whose price was reached has not filled yet (open orders only).
  wait_reason text check (wait_reason ~ '^[A-Z_]{1,40}$'),
  -- What the order holds while it is active: won for a buy, shares for a sell.
  reserved_krw numeric(28, 8) not null default 0 check (reserved_krw >= 0),
  reserved_quantity numeric(20, 8) not null default 0 check (reserved_quantity >= 0),
  reserve_fx_rate numeric(20, 8) check (reserve_fx_rate > 0),
  reserve_fx_date date,
  reserve_fx_source text check (char_length(reserve_fx_source) between 1 and 60),
  placed_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  closed_at timestamptz,
  fill_price numeric(20, 8) check (fill_price > 0),
  fill_quantity numeric(20, 8) check (fill_quantity > 0),
  fill_amount_krw numeric(28, 8) check (fill_amount_krw > 0),
  fill_fx_rate numeric(20, 8) check (fill_fx_rate > 0),
  fill_fx_date date,
  fill_fx_source text check (char_length(fill_fx_source) between 1 and 60),
  price_source text check (char_length(price_source) between 1 and 60),
  price_observed_at timestamptz,
  portfolio_trade_id uuid unique references public.finance_portfolio_transactions(id) on delete cascade,
  challenge_trade_id uuid unique references public.finance_challenge_trades(id) on delete cascade,
  -- Last time the engine picked this order up: the longest-unseen go first.
  checked_at timestamptz,
  unique (user_id, request_id),
  check ((account_kind = 'paper') = (portfolio_account_id is not null)),
  check ((account_kind = 'challenge') = (challenge_id is not null)),
  check ((market = 'KR' and currency = 'KRW' and limit_price = trunc(limit_price)) or (market = 'US' and currency = 'USD' and limit_price = round(limit_price, 4))),
  check (num_nulls(reserve_fx_rate, reserve_fx_date, reserve_fx_source) in (0, 3)),
  check (num_nulls(fill_fx_rate, fill_fx_date, fill_fx_source) in (0, 3)),
  check ((status in ('accepted', 'open')) = (closed_at is null)),
  check ((status = 'filled') = (num_nonnulls(portfolio_trade_id, challenge_trade_id) = 1)),
  check ((status = 'filled') = (num_nulls(fill_price, fill_quantity, fill_amount_krw, price_source, price_observed_at) = 0)),
  check (status <> 'filled' or fill_quantity = quantity),
  check (status <> 'filled' or (side = 'buy' and fill_price <= limit_price) or (side = 'sell' and fill_price >= limit_price)),
  check (status <> 'filled' or price_observed_at > placed_at),
  check (expires_at > placed_at)
);
create index finance_orders_active_portfolio on public.finance_orders (portfolio_account_id) where status in ('accepted', 'open');
create index finance_orders_active_challenge on public.finance_orders (challenge_id) where status in ('accepted', 'open');
create index finance_orders_due on public.finance_orders (checked_at nulls first) where status in ('accepted', 'open');
create index finance_orders_portfolio on public.finance_orders (portfolio_account_id, seq desc) where portfolio_account_id is not null;
create index finance_orders_challenge on public.finance_orders (challenge_id, seq desc) where challenge_id is not null;

-- A closed order stays as it ended, and the terms of an order never change.
create function public.finance_orders_guard()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if old.status not in ('accepted', 'open') then
    raise exception 'a closed order cannot be changed' using errcode = 'FO001';
  end if;
  if old.status = 'open' and new.status = 'accepted' then
    raise exception 'an order cannot return to accepted' using errcode = 'FO001';
  end if;
  if (new.user_id, new.account_kind, new.portfolio_account_id, new.challenge_id, new.request_id, new.market, new.exchange, new.symbol, new.side,
      new.quantity, new.limit_price, new.currency, new.reserved_krw, new.reserved_quantity, new.placed_at, new.expires_at)
    is distinct from (old.user_id, old.account_kind, old.portfolio_account_id, old.challenge_id, old.request_id, old.market, old.exchange, old.symbol, old.side,
      old.quantity, old.limit_price, old.currency, old.reserved_krw, old.reserved_quantity, old.placed_at, old.expires_at) then
    raise exception 'order terms cannot be changed' using errcode = 'FO001';
  end if;
  return new;
end;
$$;
create trigger finance_orders_guard before update on public.finance_orders
  for each row execute function public.finance_orders_guard();

alter table public.finance_orders enable row level security;
revoke all on table public.finance_orders from public, anon, authenticated, service_role;
revoke all on sequence public.finance_orders_seq_seq from public, anon, authenticated, service_role;
grant select, insert, update on table public.finance_orders to service_role;
create policy deny_direct_client_access on public.finance_orders as restrictive for all to anon, authenticated using (false) with check (false);

-- Won held by the open buy orders of one account. An order past its expiry holds nothing, swept or not.
create function public.finance_order_reserved_cash(kind text, target uuid)
returns numeric
language sql volatile security invoker
set search_path = ''
as $$
  select coalesce(sum(o.reserved_krw), 0) from public.finance_orders o
  where o.status in ('accepted', 'open') and o.expires_at > clock_timestamp()
    and case when kind = 'paper' then o.portfolio_account_id = target else o.challenge_id = target end;
$$;

-- Shares of one stock held by the open sell orders of one account.
create function public.finance_order_reserved_shares(kind text, target uuid, stock_market text, stock_exchange text, stock_symbol text)
returns numeric
language sql volatile security invoker
set search_path = ''
as $$
  select coalesce(sum(o.reserved_quantity), 0) from public.finance_orders o
  where o.status in ('accepted', 'open') and o.expires_at > clock_timestamp()
    and case when kind = 'paper' then o.portfolio_account_id = target else o.challenge_id = target end
    and o.market = stock_market and o.exchange = stock_exchange and o.symbol = stock_symbol;
$$;

-- All the cash of a practice account, reservations included (the same sum the daily shortfall check replays).
create function public.finance_order_paper_cash(target uuid)
returns numeric
language sql stable security invoker
set search_path = ''
as $$
  select coalesce((select sum(c.amount) from public.finance_portfolio_cash_ledger c where c.account_id = target), 0)
    + coalesce((select sum((case when t.side = 'buy' then -(t.quantity * t.price + t.fee + t.tax) else t.quantity * t.price - t.fee - t.tax end)
        * case when t.currency = 'KRW' then 1 else t.fx_rate end)
      from public.finance_portfolio_transactions t where t.account_id = target and t.deleted_at is null), 0);
$$;

-- Shares of one stock held in a practice account now.
create function public.finance_order_paper_held(target uuid, stock_market text, stock_exchange text, stock_symbol text)
returns numeric
language sql stable security invoker
set search_path = ''
as $$
  select coalesce(sum(case when t.side = 'buy' then t.quantity else -t.quantity end), 0)
  from public.finance_portfolio_transactions t
  where t.account_id = target and t.deleted_at is null and t.market = stock_market and t.exchange = stock_exchange and t.symbol = stock_symbol;
$$;

create function public.finance_order_json(o public.finance_orders)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select jsonb_build_object('id', o.id, 'kind', o.account_kind, 'orderType', o.order_type, 'market', o.market, 'exchange', o.exchange, 'symbol', o.symbol,
    'name', o.name, 'side', o.side, 'quantity', o.quantity, 'limitPrice', o.limit_price, 'currency', o.currency, 'memo', o.memo,
    'status', o.status, 'reason', o.reason, 'waitReason', o.wait_reason, 'reservedKrw', o.reserved_krw, 'reservedQuantity', o.reserved_quantity,
    'reserveFxRate', o.reserve_fx_rate, 'reserveFxDate', o.reserve_fx_date, 'reserveFxSource', o.reserve_fx_source,
    'placedAt', o.placed_at, 'expiresAt', o.expires_at, 'closedAt', o.closed_at,
    'fillPrice', o.fill_price, 'fillQuantity', o.fill_quantity, 'fillAmountKrw', o.fill_amount_krw,
    'fillFxRate', o.fill_fx_rate, 'fillFxDate', o.fill_fx_date, 'fillFxSource', o.fill_fx_source,
    'priceSource', o.price_source, 'priceObservedAt', o.price_observed_at, 'tradeId', coalesce(o.portfolio_trade_id, o.challenge_trade_id));
$$;

-- The orders of one account of the member: every active one, and the newest 100 closed ones.
create function public.finance_order_list(member_id uuid, kind text, target uuid)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
begin
  if kind = 'paper' then
    perform 1 from public.finance_portfolio_accounts a where a.id = target and a.user_id = member_id and a.kind = 'paper';
  elsif kind = 'challenge' then
    perform 1 from public.finance_challenges c where c.id = target and c.user_id = member_id;
  else
    return jsonb_build_object('error', 'INVALID_ORDER');
  end if;
  if not found then
    return jsonb_build_object('error', 'ACCOUNT_NOT_FOUND');
  end if;
  update public.finance_orders o set status = 'expired', reason = 'EXPIRED', wait_reason = null, closed_at = o.expires_at
  where o.id in (select x.id from public.finance_orders x
    where x.status in ('accepted', 'open') and x.expires_at <= clock_timestamp()
      and case when kind = 'paper' then x.portfolio_account_id = target else x.challenge_id = target end
    for update skip locked);
  return jsonb_build_object('serverTime', clock_timestamp(), 'reservedKrw', public.finance_order_reserved_cash(kind, target),
    'orders', coalesce((select jsonb_agg(public.finance_order_json(o) order by o.seq desc) from public.finance_orders o
      where o.id in (
        select x.id from public.finance_orders x
          where x.status in ('accepted', 'open') and case when kind = 'paper' then x.portfolio_account_id = target else x.challenge_id = target end
        union all
        (select x.id from public.finance_orders x
          where x.status not in ('accepted', 'open') and case when kind = 'paper' then x.portfolio_account_id = target else x.challenge_id = target end
          order by x.seq desc limit 100))), '[]'::jsonb));
end;
$$;

-- Accepts one limit order and reserves what it needs, atomically. `spec` is built by the server (session, expiry, rate);
-- cash and shares are judged here under the account lock. A request that fails those checks is stored as rejected.
create function public.finance_order_place(member_id uuid, kind text, target uuid, request uuid, spec jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  account public.finance_portfolio_accounts;
  challenge public.finance_challenges;
  previous public.finance_orders;
  next_row public.finance_orders;
  v_open timestamptz;
  v_close timestamptz;
  v_now timestamptz;
  v_need numeric;
  refusal text;
begin
  if kind = 'paper' then
    select * into account from public.finance_portfolio_accounts a where a.id = target and a.user_id = member_id and a.kind = 'paper' for update;
  elsif kind = 'challenge' then
    select * into challenge from public.finance_challenges c where c.id = target and c.user_id = member_id for update;
  else
    return jsonb_build_object('error', 'INVALID_ORDER');
  end if;
  if not found then
    return jsonb_build_object('error', 'ACCOUNT_NOT_FOUND');
  end if;
  begin
    next_row.market := spec ->> 'market';
    next_row.exchange := spec ->> 'exchange';
    next_row.symbol := spec ->> 'symbol';
    next_row.name := nullif(spec ->> 'name', '');
    next_row.side := spec ->> 'side';
    next_row.quantity := (spec ->> 'quantity')::numeric;
    next_row.limit_price := (spec ->> 'limitPrice')::numeric;
    next_row.memo := nullif(spec ->> 'memo', '');
    next_row.reserve_fx_rate := (spec ->> 'fxRate')::numeric(20, 8);
    next_row.reserve_fx_date := (spec ->> 'fxDate')::date;
    next_row.reserve_fx_source := spec ->> 'fxSource';
    next_row.expires_at := (spec ->> 'expiresAt')::timestamptz;
    v_open := (spec ->> 'windowOpen')::timestamptz;
    v_close := (spec ->> 'windowClose')::timestamptz;
  exception when data_exception then
    return jsonb_build_object('error', 'INVALID_ORDER');
  end;
  -- Judged before the values are stored: a numeric(20,8) column would otherwise round a finer price into a valid one.
  if request is null or next_row.market is null or next_row.market not in ('KR', 'US') or next_row.side is null or next_row.side not in ('buy', 'sell')
    or coalesce(next_row.exchange, '') !~ '^[A-Z0-9_-]{1,24}$' or coalesce(next_row.symbol, '') !~ '^[A-Z0-9._-]{1,32}$'
    or char_length(next_row.name) > 120 or char_length(next_row.memo) > 120
    or next_row.quantity is null or next_row.quantity < 1 or next_row.quantity > 1000000000 or next_row.quantity <> trunc(next_row.quantity)
    or next_row.limit_price is null or next_row.limit_price <= 0 or next_row.limit_price > 1000000000
    or next_row.limit_price <> round(next_row.limit_price, case next_row.market when 'KR' then 0 else 4 end)
    or next_row.expires_at is null or v_open is null or v_close is null
    or (next_row.market = 'US' and (next_row.reserve_fx_rate is null or next_row.reserve_fx_rate <= 0 or next_row.reserve_fx_date is null or coalesce(next_row.reserve_fx_source, '') = ''))
    or (next_row.market = 'KR' and num_nonnulls(next_row.reserve_fx_rate, next_row.reserve_fx_date, next_row.reserve_fx_source) > 0) then
    return jsonb_build_object('error', 'INVALID_ORDER');
  end if;

  -- A repeat of a request that already arrived answers with that order, whatever became of it.
  select * into previous from public.finance_orders o where o.user_id = member_id and o.request_id = request;
  if found then
    if (previous.account_kind, coalesce(previous.portfolio_account_id, previous.challenge_id), previous.market, previous.exchange, previous.symbol, previous.side, previous.quantity, previous.limit_price)
      is distinct from (kind, target, next_row.market, next_row.exchange, next_row.symbol, next_row.side, next_row.quantity, next_row.limit_price) then
      return jsonb_build_object('error', 'REQUEST_REUSED');
    end if;
    return jsonb_build_object('order', public.finance_order_json(previous));
  end if;

  v_now := clock_timestamp();
  if kind = 'paper' then
    if account.status <> 'active' then
      return jsonb_build_object('error', 'ACCOUNT_CLOSED');
    end if;
  else
    if challenge.status <> 'active' then
      return jsonb_build_object('error', case challenge.status when 'abandoned' then 'CHALLENGE_ABANDONED' else 'CHALLENGE_ENDED' end);
    end if;
    if v_now >= challenge.ends_at then
      return jsonb_build_object('error', 'CHALLENGE_ENDED');
    end if;
    if (next_row.market = 'KR' and challenge.markets = 'US') or (next_row.market = 'US' and challenge.markets = 'KR') then
      return jsonb_build_object('error', 'MARKET_NOT_ALLOWED');
    end if;
    next_row.expires_at := least(next_row.expires_at, challenge.ends_at);
  end if;
  -- Orders are taken only inside a tradable window, re-checked at the moment the lock is held. A day order lives less than a day.
  if v_now < v_open or v_now >= v_close or next_row.expires_at <= v_now or next_row.expires_at > v_now + interval '24 hours' then
    return jsonb_build_object('error', 'MARKET_CLOSED');
  end if;
  if (select count(*) from public.finance_orders o
      where case when kind = 'paper' then o.portfolio_account_id = target else o.challenge_id = target end) >= 5000
    or (select count(*) from public.finance_orders o where o.status in ('accepted', 'open') and o.expires_at > v_now
      and case when kind = 'paper' then o.portfolio_account_id = target else o.challenge_id = target end) >= 50 then
    return jsonb_build_object('error', 'ORDER_LIMIT');
  end if;

  if next_row.side = 'buy' then
    -- Rounded up to the won, at the rate of the moment. No margin is added on top.
    v_need := ceil(next_row.quantity * next_row.limit_price * coalesce(next_row.reserve_fx_rate, 1));
    if v_need > (case when kind = 'paper' then public.finance_order_paper_cash(target) else challenge.cash end) - public.finance_order_reserved_cash(kind, target) then
      refusal := 'INSUFFICIENT_CASH';
    end if;
  elsif next_row.quantity > (case when kind = 'paper' then public.finance_order_paper_held(target, next_row.market, next_row.exchange, next_row.symbol)
      else public.finance_challenge_held(target, next_row.market, next_row.exchange, next_row.symbol) end)
      - public.finance_order_reserved_shares(kind, target, next_row.market, next_row.exchange, next_row.symbol) then
    refusal := 'OVERSELL';
  end if;

  begin
    insert into public.finance_orders (user_id, account_kind, portfolio_account_id, challenge_id, request_id, market, exchange, symbol, name, side,
      quantity, limit_price, currency, memo, status, reason, reserved_krw, reserved_quantity, reserve_fx_rate, reserve_fx_date, reserve_fx_source, placed_at, expires_at, closed_at)
    values (member_id, kind, case when kind = 'paper' then target end, case when kind = 'challenge' then target end, request,
      next_row.market, next_row.exchange, next_row.symbol, next_row.name, next_row.side, next_row.quantity, next_row.limit_price,
      case next_row.market when 'KR' then 'KRW' else 'USD' end, next_row.memo,
      case when refusal is null then 'accepted' else 'rejected' end, refusal,
      case when refusal is null and next_row.side = 'buy' then v_need else 0 end,
      case when refusal is null and next_row.side = 'sell' then next_row.quantity else 0 end,
      next_row.reserve_fx_rate, next_row.reserve_fx_date, next_row.reserve_fx_source, v_now, next_row.expires_at,
      case when refusal is null then null else v_now end)
    returning * into next_row;
  exception
    when unique_violation then
      -- The same request id arriving on another account of the member at the same moment.
      return jsonb_build_object('error', 'REQUEST_REUSED');
    when check_violation or not_null_violation or numeric_value_out_of_range then
      return jsonb_build_object('error', 'INVALID_ORDER');
  end;
  return jsonb_build_object('order', public.finance_order_json(next_row));
end;
$$;

-- Cancels an order that is still active. Against a fill running at the same moment, whichever takes the account lock first wins.
create function public.finance_order_cancel(member_id uuid, target uuid)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  found_row public.finance_orders;
  v_now timestamptz;
begin
  select * into found_row from public.finance_orders o where o.id = target and o.user_id = member_id;
  if not found then
    return jsonb_build_object('error', 'ORDER_NOT_FOUND');
  end if;
  if found_row.account_kind = 'paper' then
    perform 1 from public.finance_portfolio_accounts a where a.id = found_row.portfolio_account_id for update;
  else
    perform 1 from public.finance_challenges c where c.id = found_row.challenge_id for update;
  end if;
  select * into found_row from public.finance_orders o where o.id = target for update;
  if found_row.status = 'cancelled' then
    return jsonb_build_object('order', public.finance_order_json(found_row));
  end if;
  if found_row.status not in ('accepted', 'open') then
    return jsonb_build_object('error', case found_row.status when 'filled' then 'ORDER_FILLED' when 'expired' then 'ORDER_EXPIRED' else 'ORDER_CLOSED' end);
  end if;
  v_now := clock_timestamp();
  if found_row.expires_at <= v_now then
    update public.finance_orders o set status = 'expired', reason = 'EXPIRED', wait_reason = null, closed_at = o.expires_at where o.id = target;
    return jsonb_build_object('error', 'ORDER_EXPIRED');
  end if;
  update public.finance_orders o set status = 'cancelled', reason = 'USER_CANCELLED', wait_reason = null, closed_at = v_now
  where o.id = target returning * into found_row;
  return jsonb_build_object('order', public.finance_order_json(found_row));
end;
$$;

-- What the engine has to look at: closes what has run out of time, then hands out the active orders seen longest ago.
create function public.finance_order_due(batch integer default 500)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  listed jsonb;
begin
  update public.finance_orders o set status = 'expired', reason = 'EXPIRED', wait_reason = null, closed_at = o.expires_at
  where o.id in (select x.id from public.finance_orders x
    where x.status in ('accepted', 'open') and x.expires_at <= clock_timestamp() for update skip locked);
  with picked as (
    select x.id from public.finance_orders x
    join public.finance_members m on m.user_id = x.user_id and m.status = 'approved'
    where x.status in ('accepted', 'open') and x.expires_at > clock_timestamp()
    order by x.checked_at nulls first, x.seq limit least(greatest(batch, 1), 1000) for update of x skip locked
  ), touched as (
    update public.finance_orders o set status = 'open', checked_at = clock_timestamp() from picked p where o.id = p.id returning o.*
  )
  select jsonb_agg(jsonb_build_object('id', t.id, 'userId', t.user_id, 'kind', t.account_kind, 'market', t.market, 'exchange', t.exchange, 'symbol', t.symbol,
    'side', t.side, 'limitPrice', t.limit_price, 'placedAt', t.placed_at, 'expiresAt', t.expires_at, 'waitReason', t.wait_reason) order by t.seq) into listed
  from touched t;
  return coalesce(listed, '[]'::jsonb);
end;
$$;

-- Fills one order in full, or does nothing. `fill` carries the price the server observed, the window it judged and, for a
-- dollar order, the rate of the moment. Everything is checked again here against the database clock and the locked rows.
-- Answers {"order": ...} when filled (or already filled), otherwise {"error": code}; an order that stays active keeps its reservation.
create function public.finance_order_fill(target uuid, fill jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  ord public.finance_orders;
  account public.finance_portfolio_accounts;
  challenge public.finance_challenges;
  v_price numeric;
  v_rate numeric(20, 8);
  v_rate_date date;
  v_rate_source text := nullif(fill ->> 'fxSource', '');
  v_source text := nullif(fill ->> 'priceSource', '');
  v_observed timestamptz;
  v_open timestamptz;
  v_close timestamptz;
  v_from timestamptz;
  v_now timestamptz;
  v_amount numeric(28, 8);
  v_cash numeric;
  v_held numeric;
  v_trade uuid;
begin
  select * into ord from public.finance_orders o where o.id = target;
  if not found then
    return jsonb_build_object('error', 'ORDER_NOT_FOUND');
  end if;
  if ord.account_kind = 'paper' then
    select * into account from public.finance_portfolio_accounts a where a.id = ord.portfolio_account_id for update;
  else
    select * into challenge from public.finance_challenges c where c.id = ord.challenge_id for update;
  end if;
  select * into ord from public.finance_orders o where o.id = target for update;
  if not found then
    return jsonb_build_object('error', 'ORDER_NOT_FOUND');
  end if;
  if ord.status = 'filled' then
    return jsonb_build_object('order', public.finance_order_json(ord));
  end if;
  if ord.status not in ('accepted', 'open') then
    return jsonb_build_object('error', 'ORDER_CLOSED');
  end if;
  v_now := clock_timestamp();
  if ord.expires_at <= v_now then
    update public.finance_orders o set status = 'expired', reason = 'EXPIRED', wait_reason = null, closed_at = o.expires_at where o.id = target;
    return jsonb_build_object('error', 'ORDER_EXPIRED');
  end if;
  if ord.account_kind = 'paper' then
    if account.status <> 'active' then
      update public.finance_orders o set status = 'cancelled', reason = 'ACCOUNT_RESET', wait_reason = null, closed_at = v_now where o.id = target;
      return jsonb_build_object('error', 'ORDER_CLOSED');
    end if;
  elsif challenge.status <> 'active' or v_now >= challenge.ends_at then
    update public.finance_orders o set status = case when challenge.status = 'abandoned' then 'cancelled' else 'expired' end,
      reason = case when challenge.status = 'abandoned' then 'CHALLENGE_ABANDONED' else 'CHALLENGE_ENDED' end, wait_reason = null, closed_at = v_now where o.id = target;
    return jsonb_build_object('error', 'ORDER_CLOSED');
  end if;
  if not exists (select 1 from public.finance_members m where m.user_id = ord.user_id and m.status = 'approved') then
    return jsonb_build_object('error', 'MEMBER_NOT_APPROVED');
  end if;

  begin
    v_price := (fill ->> 'price')::numeric;
    v_rate := (fill ->> 'fxRate')::numeric(20, 8);
    v_rate_date := (fill ->> 'fxDate')::date;
    v_observed := (fill ->> 'priceObservedAt')::timestamptz;
    v_open := (fill ->> 'windowOpen')::timestamptz;
    v_close := (fill ->> 'windowClose')::timestamptz;
    v_from := (fill ->> 'priceNotBefore')::timestamptz;
  exception when data_exception then
    return jsonb_build_object('error', 'INVALID_FILL');
  end;
  if v_price is null or v_price <= 0 or v_price > 1000000000 or v_price <> round(v_price, 8) or v_source is null
    or v_observed is null or v_open is null or v_close is null or v_from is null or v_close <= v_open or v_close - v_open > interval '12 hours' or v_from < v_open
    or (ord.market = 'US' and (v_rate is null or v_rate <= 0 or v_rate_date is null or v_rate_source is null))
    or (ord.market = 'KR' and num_nonnulls(v_rate, v_rate_date, v_rate_source) > 0) then
    return jsonb_build_object('error', 'INVALID_FILL');
  end if;
  if v_now < v_open or v_now >= v_close then
    return jsonb_build_object('error', 'MARKET_CLOSED');
  end if;
  -- Only a price observed after the order was accepted, inside this window, within the last 120 seconds. A provider clock may
  -- run up to 5 seconds ahead (accepted below), so a price stamped within 5 seconds of acceptance may have been known before it.
  if v_observed <= ord.placed_at + interval '5 seconds' or v_observed < v_from or v_observed < v_now - interval '120 seconds' or v_observed > v_now + interval '5 seconds' then
    return jsonb_build_object('error', 'STALE_QUOTE');
  end if;
  if (ord.side = 'buy' and v_price > ord.limit_price) or (ord.side = 'sell' and v_price < ord.limit_price) then
    return jsonb_build_object('error', 'PRICE_NOT_MET');
  end if;

  -- Judged before the assignment: the amount columns hold fewer than 20 integer digits.
  if round(ord.quantity * v_price * coalesce(v_rate, 1), 8) >= 1e20 then
    return jsonb_build_object('error', 'INVALID_FILL');
  end if;
  v_amount := ord.quantity * v_price * coalesce(v_rate, 1);
  if v_amount <= 0 then
    return jsonb_build_object('error', 'INVALID_FILL');
  end if;
  if ord.side = 'buy' then
    -- This order may use its own reservation and any free cash, never what another order holds.
    v_cash := (case when ord.account_kind = 'paper' then public.finance_order_paper_cash(ord.portfolio_account_id) else challenge.cash end)
      - (public.finance_order_reserved_cash(ord.account_kind, coalesce(ord.portfolio_account_id, ord.challenge_id)) - ord.reserved_krw);
    if v_amount > v_cash then
      update public.finance_orders o set wait_reason = case when ord.market = 'US' then 'FX_SHORTFALL' else 'CASH_SHORTFALL' end where o.id = target;
      return jsonb_build_object('error', case when ord.market = 'US' then 'FX_SHORTFALL' else 'CASH_SHORTFALL' end);
    end if;
  else
    v_held := case when ord.account_kind = 'paper' then public.finance_order_paper_held(ord.portfolio_account_id, ord.market, ord.exchange, ord.symbol)
      else public.finance_challenge_held(ord.challenge_id, ord.market, ord.exchange, ord.symbol) end;
    if ord.quantity > v_held - (public.finance_order_reserved_shares(ord.account_kind, coalesce(ord.portfolio_account_id, ord.challenge_id), ord.market, ord.exchange, ord.symbol) - ord.reserved_quantity) then
      update public.finance_orders o set status = 'rejected', reason = 'OVERSELL', wait_reason = null, closed_at = v_now where o.id = target;
      return jsonb_build_object('error', 'OVERSELL');
    end if;
  end if;

  if ord.account_kind = 'paper' then
    if (select count(*) from public.finance_portfolio_transactions t where t.account_id = ord.portfolio_account_id) >= 5000 then
      update public.finance_orders o set status = 'rejected', reason = 'TRADE_LIMIT', wait_reason = null, closed_at = v_now where o.id = target;
      return jsonb_build_object('error', 'TRADE_LIMIT');
    end if;
  elsif (select count(*) from public.finance_challenge_trades t where t.challenge_id = ord.challenge_id) >= 2000 then
    update public.finance_orders o set status = 'rejected', reason = 'TRADE_LIMIT', wait_reason = null, closed_at = v_now where o.id = target;
    return jsonb_build_object('error', 'TRADE_LIMIT');
  end if;

  -- Last look before the ledger row: the window, the expiry, the challenge end and the quote age at this moment.
  v_now := clock_timestamp();
  if v_now >= least(v_close, ord.expires_at) or (ord.account_kind = 'challenge' and v_now >= challenge.ends_at) then
    return jsonb_build_object('error', 'MARKET_CLOSED');
  end if;
  if v_observed < v_now - interval '120 seconds' then
    return jsonb_build_object('error', 'STALE_QUOTE');
  end if;

  if ord.account_kind = 'paper' then
    insert into public.finance_portfolio_transactions (account_id, request_id, market, exchange, symbol, name, side, trade_date, quantity, price, currency, fx_rate, fx_date, fx_source, memo)
    values (ord.portfolio_account_id, gen_random_uuid(), ord.market, ord.exchange, ord.symbol, ord.name, ord.side, (v_now at time zone 'Asia/Seoul')::date,
      ord.quantity, v_price, ord.currency, v_rate, v_rate_date, v_rate_source, ord.memo)
    returning id into v_trade;
    update public.finance_portfolio_accounts a set revision = a.revision + 1, updated_at = now() where a.id = ord.portfolio_account_id;
    update public.finance_orders o set status = 'filled', wait_reason = null, closed_at = v_now, fill_price = v_price, fill_quantity = o.quantity, fill_amount_krw = v_amount,
      fill_fx_rate = v_rate, fill_fx_date = v_rate_date, fill_fx_source = v_rate_source, price_source = v_source, price_observed_at = v_observed, portfolio_trade_id = v_trade
    where o.id = target returning * into ord;
  else
    insert into public.finance_challenge_trades (challenge_id, request_id, market, exchange, symbol, name, side, quantity, price, currency, amount_krw,
      fx_rate, fx_date, fx_source, price_source, price_observed_at, executed_at, memo)
    values (ord.challenge_id, gen_random_uuid(), ord.market, ord.exchange, ord.symbol, ord.name, ord.side, ord.quantity, v_price, ord.currency, v_amount,
      v_rate, v_rate_date, v_rate_source, v_source, v_observed, v_now, ord.memo)
    returning id into v_trade;
    update public.finance_challenges c set cash = c.cash + case when ord.side = 'buy' then -v_amount else v_amount end, revision = c.revision + 1, updated_at = now()
    where c.id = ord.challenge_id;
    update public.finance_orders o set status = 'filled', wait_reason = null, closed_at = v_now, fill_price = v_price, fill_quantity = o.quantity, fill_amount_krw = v_amount,
      fill_fx_rate = v_rate, fill_fx_date = v_rate_date, fill_fx_source = v_rate_source, price_source = v_source, price_observed_at = v_observed, challenge_trade_id = v_trade
    where o.id = target returning * into ord;
  end if;
  return jsonb_build_object('order', public.finance_order_json(ord));
end;
$$;

-- A challenge that stops being active (end reached, abandoned) and a practice account that is reset take their open orders
-- with them, in the same transaction and whichever function made the change.
create function public.finance_orders_close_with_challenge()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if old.status = 'active' and new.status <> 'active' then
    update public.finance_orders o set
      status = case when new.status = 'abandoned' then 'cancelled' else 'expired' end,
      reason = case when new.status = 'abandoned' then 'CHALLENGE_ABANDONED' else 'CHALLENGE_ENDED' end,
      wait_reason = null, closed_at = clock_timestamp()
    where o.challenge_id = new.id and o.status in ('accepted', 'open');
  end if;
  return null;
end;
$$;
create trigger finance_orders_close_with_challenge after update of status on public.finance_challenges
  for each row execute function public.finance_orders_close_with_challenge();

create function public.finance_orders_close_with_account()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if old.status = 'active' and new.status = 'closed' then
    update public.finance_orders o set status = 'cancelled', reason = 'ACCOUNT_RESET', wait_reason = null, closed_at = clock_timestamp()
    where o.portfolio_account_id = new.id and o.status in ('accepted', 'open');
  end if;
  return null;
end;
$$;
create trigger finance_orders_close_with_account after update of status on public.finance_portfolio_accounts
  for each row execute function public.finance_orders_close_with_account();

revoke all on function public.finance_orders_guard() from public, anon, authenticated, service_role;
revoke all on function public.finance_orders_close_with_challenge() from public, anon, authenticated, service_role;
revoke all on function public.finance_orders_close_with_account() from public, anon, authenticated, service_role;
revoke all on function public.finance_order_reserved_cash(text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_order_reserved_shares(text, uuid, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.finance_order_paper_cash(uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_order_paper_held(uuid, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.finance_order_json(public.finance_orders) from public, anon, authenticated, service_role;
revoke all on function public.finance_order_list(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_order_place(uuid, text, uuid, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.finance_order_cancel(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_order_due(integer) from public, anon, authenticated, service_role;
revoke all on function public.finance_order_fill(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.finance_order_reserved_cash(text, uuid) to service_role;
grant execute on function public.finance_order_reserved_shares(text, uuid, text, text, text) to service_role;
grant execute on function public.finance_order_paper_cash(uuid) to service_role;
grant execute on function public.finance_order_paper_held(uuid, text, text, text) to service_role;
grant execute on function public.finance_order_json(public.finance_orders) to service_role;
grant execute on function public.finance_order_list(uuid, text, uuid) to service_role;
grant execute on function public.finance_order_place(uuid, text, uuid, uuid, jsonb) to service_role;
grant execute on function public.finance_order_cancel(uuid, uuid) to service_role;
grant execute on function public.finance_order_due(integer) to service_role;
grant execute on function public.finance_order_fill(uuid, jsonb) to service_role;

-- ---- The two existing write functions, unchanged except for the reservation checks (and, for the ledger, the fill-record guard).
create or replace function public.finance_portfolio_trade(member_id uuid, account uuid, action text, target uuid, expected integer, request uuid, trade jsonb)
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

  -- A trade written by a filled limit order is the record of that fill: only its note and tags may change.
  if action <> 'create' and owned.kind = 'paper'
    and exists (select 1 from public.finance_orders o where o.portfolio_trade_id = target) then
    if action = 'delete' or (previous.market, previous.exchange, previous.symbol, previous.side, previous.trade_date, previous.quantity, previous.price, previous.fee, previous.tax)
      is distinct from (next_row.market, next_row.exchange, next_row.symbol, next_row.side, next_row.trade_date, next_row.quantity, next_row.price, next_row.fee, next_row.tax) then
      return jsonb_build_object('error', 'ORDER_FILLED_TRADE');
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
    -- What open limit orders hold is not available to a market trade or an edit.
    if refusal is null and owned.kind = 'paper' then
      if public.finance_order_reserved_cash('paper', account) > 0
        and public.finance_order_paper_cash(account) - public.finance_order_reserved_cash('paper', account) < 0 then
        refusal := jsonb_build_object('error', 'INSUFFICIENT_CASH');
      elsif action <> 'delete' and public.finance_order_reserved_shares('paper', account, next_row.market, next_row.exchange, next_row.symbol)
        > greatest(public.finance_order_paper_held(account, next_row.market, next_row.exchange, next_row.symbol), 0) then
        refusal := jsonb_build_object('error', 'OVERSELL', 'symbol', next_row.symbol);
      elsif action <> 'create' and public.finance_order_reserved_shares('paper', account, previous.market, previous.exchange, previous.symbol)
        > greatest(public.finance_order_paper_held(account, previous.market, previous.exchange, previous.symbol), 0) then
        refusal := jsonb_build_object('error', 'OVERSELL', 'symbol', previous.symbol);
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

create or replace function public.finance_challenge_trade(member_id uuid, target uuid, request uuid, fill jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  owned public.finance_challenges;
  previous public.finance_challenge_trades;
  v_market text := fill ->> 'market';
  v_exchange text := fill ->> 'exchange';
  v_symbol text := fill ->> 'symbol';
  v_side text := fill ->> 'side';
  v_quantity numeric(20, 8);
  v_price numeric(20, 8);
  v_currency text := fill ->> 'currency';
  v_rate numeric(20, 8);
  v_rate_date date;
  v_observed timestamptz;
  v_amount numeric(28, 8);
  v_held numeric;
  v_open timestamptz;
  v_close timestamptz;
  v_from timestamptz;
  v_now timestamptz;
begin
  select * into owned from public.finance_challenges c where c.id = target and c.user_id = member_id for update;
  if not found then
    return jsonb_build_object('error', 'CHALLENGE_NOT_FOUND');
  end if;
  begin
    v_quantity := (fill ->> 'quantity')::numeric(20, 8);
    v_price := (fill ->> 'price')::numeric(20, 8);
    v_rate := (fill ->> 'fxRate')::numeric(20, 8);
    v_rate_date := (fill ->> 'fxDate')::date;
    v_observed := (fill ->> 'priceObservedAt')::timestamptz;
    v_open := (fill ->> 'windowOpen')::timestamptz;
    v_close := (fill ->> 'windowClose')::timestamptz;
    v_from := (fill ->> 'priceNotBefore')::timestamptz;
  exception when data_exception then
    return jsonb_build_object('error', 'INVALID_TRADE');
  end;
  if request is null or v_market not in ('KR', 'US') or v_side not in ('buy', 'sell') or v_quantity is null or v_quantity <= 0 or v_price is null or v_price <= 0
    or v_observed is null or v_open is null or v_close is null or v_from is null or v_close <= v_open or v_close - v_open > interval '12 hours'
    or v_from < v_open or coalesce(v_exchange, '') = '' or coalesce(v_symbol, '') = ''
    or v_currency is distinct from (case v_market when 'KR' then 'KRW' else 'USD' end)
    or (v_market = 'US' and (v_rate is null or v_rate <= 0 or v_rate_date is null or coalesce(fill ->> 'fxSource', '') = ''))
    or (v_market = 'KR' and v_rate is not null) then
    return jsonb_build_object('error', 'INVALID_TRADE');
  end if;
  -- A repeat of a request that already arrived records nothing more.
  select * into previous from public.finance_challenge_trades t where t.challenge_id = target and t.request_id = request;
  if found then
    if (previous.market, previous.exchange, previous.symbol, previous.side, previous.quantity) is distinct from (v_market, v_exchange, v_symbol, v_side, v_quantity) then
      return jsonb_build_object('error', 'REQUEST_REUSED');
    end if;
    return jsonb_build_object('challenge', public.finance_challenge_state(target), 'tradeId', previous.id);
  end if;
  if owned.status <> 'active' then
    return jsonb_build_object('error', case owned.status when 'abandoned' then 'CHALLENGE_ABANDONED' else 'CHALLENGE_ENDED' end);
  end if;
  -- clock_timestamp(): a trade that waited for the row lock is judged at the moment it gets the row, not when it was sent.
  if clock_timestamp() >= owned.ends_at then
    update public.finance_challenges c set status = 'finalizing', revision = c.revision + 1, updated_at = now() where c.id = target;
    return jsonb_build_object('error', 'CHALLENGE_ENDED');
  end if;
  if (v_market = 'KR' and owned.markets = 'US') or (v_market = 'US' and owned.markets = 'KR') then
    return jsonb_build_object('error', 'MARKET_NOT_ALLOWED');
  end if;
  -- The trading window (start, end, and the earliest price time that belongs to it) is the server's own judgement. It is
  -- re-checked here at the moment the row lock is held: a request that waited for the lock, or a window that closed on
  -- the way, is refused. The challenge end caps the window.
  v_now := clock_timestamp();
  if v_now < v_open or v_now >= least(v_close, owned.ends_at) then
    return jsonb_build_object('error', 'MARKET_CLOSED');
  end if;
  -- The price must be one the server observed just now (120 s), inside this window, never an old one.
  if v_observed < v_now - interval '120 seconds' or v_observed > v_now + interval '5 seconds' or v_observed < v_from then
    return jsonb_build_object('error', 'STALE_QUOTE');
  end if;
  if (select count(*) from public.finance_challenge_trades t where t.challenge_id = target) >= 2000 then
    return jsonb_build_object('error', 'TRADE_LIMIT');
  end if;
  v_amount := v_quantity * v_price * case when v_market = 'US' then v_rate else 1 end;
  if v_amount <= 0 then
    return jsonb_build_object('error', 'INVALID_TRADE');
  end if;
  if v_side = 'buy' then
    if v_amount > owned.cash - public.finance_order_reserved_cash('challenge', target) then
      return jsonb_build_object('error', 'INSUFFICIENT_CASH');
    end if;
  else
    v_held := public.finance_challenge_held(target, v_market, v_exchange, v_symbol);
    if v_quantity > v_held - public.finance_order_reserved_shares('challenge', target, v_market, v_exchange, v_symbol) then
      return jsonb_build_object('error', 'OVERSELL', 'symbol', v_symbol);
    end if;
  end if;
  -- Last look before the ledger row: the window, the challenge end and the 120 s quote age, once more at this moment.
  v_now := clock_timestamp();
  if v_now >= least(v_close, owned.ends_at) then
    return jsonb_build_object('error', 'MARKET_CLOSED');
  end if;
  if v_observed < v_now - interval '120 seconds' then
    return jsonb_build_object('error', 'STALE_QUOTE');
  end if;
  begin
    insert into public.finance_challenge_trades (challenge_id, request_id, market, exchange, symbol, name, side, quantity, price, currency, amount_krw,
      fx_rate, fx_date, fx_source, price_source, price_observed_at, executed_at, memo)
    values (target, request, v_market, v_exchange, v_symbol, nullif(fill ->> 'name', ''), v_side, v_quantity, v_price, v_currency, v_amount,
      v_rate, v_rate_date, nullif(fill ->> 'fxSource', ''), fill ->> 'priceSource', v_observed, clock_timestamp(), nullif(fill ->> 'memo', ''));
  exception when check_violation or not_null_violation or numeric_value_out_of_range then
    return jsonb_build_object('error', 'INVALID_TRADE');
  end;
  update public.finance_challenges c set cash = c.cash + case when v_side = 'buy' then -v_amount else v_amount end,
    revision = c.revision + 1, updated_at = now() where c.id = target;
  return jsonb_build_object('challenge', public.finance_challenge_state(target),
    'tradeId', (select t.id from public.finance_challenge_trades t where t.challenge_id = target and t.request_id = request));
end;
$$;
commit;
