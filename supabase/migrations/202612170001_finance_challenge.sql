-- Investment challenge: one independent virtual account per participation, with an append-only trade ledger.
-- PREPARED ONLY. Do not apply to production without explicit approval. Rollback: ops/supabase/challenge/rollback-202612170001.sql
-- Server-only like every finance table: RLS on, no client grants, restrictive deny policy for anon/authenticated,
-- service_role works through functions only. Existing tables, rows and policies are not touched.
-- Why new tables and not the v3.19 portfolio tables: that ledger is editable, back-datable and takes a price typed by the
-- member, and its kind/amount checks would have to be loosened on live member data. A challenge trade is none of those:
-- the server sets its price and time, and it can never change. The row lock, request-id and numeric patterns are reused.
-- Virtual money only: no payment, deposit or withdrawal exists behind any of this.
-- Known limit: holdings are share counts from the ledger; stock splits and mergers are not adjusted (no corporate-action source).
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $$
begin
  if to_regclass('public.finance_members') is null then
    raise exception 'Apply the earlier finance migrations first';
  end if;
  if to_regclass('public.finance_challenges') is not null then
    raise exception 'finance_challenges already exists';
  end if;
end;
$$;

-- A joined challenge starts at once: the join instant is the start and the virtual principal is fixed with it.
-- status: active (trading) -> finalizing (ended, waiting for final prices) -> completed, or active -> abandoned.
create table public.finance_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.finance_members(user_id) on delete cascade,
  request_id uuid not null,
  weeks smallint not null check (weeks in (1, 2, 4)),
  markets text not null check (markets in ('KR', 'US', 'KR_US')),
  principal numeric(20, 0) not null check (principal in (100000, 300000, 500000, 1000000, 5000000, 10000000, 30000000, 50000000, 100000000)),
  -- Orderable cash. Moved only by the trade function, never below zero.
  cash numeric(28, 8) not null check (cash >= 0),
  first_week date not null,
  started_at timestamptz not null default now(),
  ends_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'finalizing', 'completed', 'abandoned')),
  revision integer not null default 1 check (revision > 0),
  abandoned_at timestamptz,
  settled_at timestamptz,
  -- Last time the sweep picked this one up for valuation: the oldest attempt goes first, so unpriceable ones cannot starve the rest.
  settle_tried_at timestamptz,
  -- Fixed once, never recomputed: the valuation inputs (price, trading day, source, rate) and the totals derived from them.
  result jsonb,
  final_stock_value numeric(28, 8),
  final_total numeric(28, 8),
  pnl numeric(28, 8),
  return_percent numeric(14, 4),
  trade_count integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, request_id),
  check (ends_at > started_at),
  check ((status = 'abandoned') = (abandoned_at is not null)),
  check ((result is null) = (settled_at is null)),
  check (result is null or status in ('completed', 'abandoned')),
  check (status <> 'completed' or result is not null)
);
-- One running challenge per member, enforced here as well as in the function.
create unique index finance_challenges_one_running on public.finance_challenges (user_id) where status in ('active', 'finalizing');
create index finance_challenges_user on public.finance_challenges (user_id, started_at desc);
create index finance_challenges_due on public.finance_challenges (ends_at) where status in ('active', 'finalizing');

-- Executed trades. No update or delete privilege exists and an update is refused outright by the trigger below.
create table public.finance_challenge_trades (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  challenge_id uuid not null references public.finance_challenges(id) on delete cascade,
  request_id uuid not null,
  market text not null check (market in ('KR', 'US')),
  exchange text not null check (exchange ~ '^[A-Z0-9_-]{1,24}$'),
  symbol text not null check (symbol ~ '^[A-Z0-9._-]{1,32}$'),
  name text check (char_length(name) between 1 and 120),
  side text not null check (side in ('buy', 'sell')),
  quantity numeric(20, 8) not null check (quantity > 0 and quantity <= 1000000000),
  price numeric(20, 8) not null check (price > 0 and price <= 1000000000),
  currency text not null,
  fee numeric(20, 8) not null default 0 check (fee >= 0),
  tax numeric(20, 8) not null default 0 check (tax >= 0),
  -- KRW value of the fill (quantity x price x rate) and the KRW fee/tax, as booked against cash.
  amount_krw numeric(28, 8) not null check (amount_krw > 0),
  fx_rate numeric(20, 8) check (fx_rate > 0),
  fx_date date,
  fx_source text check (char_length(fx_source) between 1 and 60),
  -- Where and when the fill price was observed, as the server saw it.
  price_source text not null check (char_length(price_source) between 1 and 60),
  price_observed_at timestamptz not null,
  executed_at timestamptz not null default now(),
  -- A note of the member. Kept apart from the fill: it is the only free text and never enters a calculation.
  memo text check (char_length(memo) between 1 and 120),
  unique (challenge_id, request_id),
  check ((market = 'KR' and currency = 'KRW') or (market = 'US' and currency = 'USD')),
  check ((currency = 'USD') = (fx_rate is not null)),
  check (num_nulls(fx_rate, fx_date, fx_source) in (0, 3)),
  check (price_observed_at <= executed_at + interval '1 minute')
);
create index finance_challenge_trades_by_challenge on public.finance_challenge_trades (challenge_id, seq);

create function public.finance_challenge_trades_frozen()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  raise exception 'challenge trades cannot be changed' using errcode = 'FC002';
end;
$$;
create trigger finance_challenge_trades_frozen before update on public.finance_challenge_trades
  for each row execute function public.finance_challenge_trades_frozen();

-- A settled result is fixed. Only the one-time settlement (result still empty) may write it.
create function public.finance_challenges_settled_frozen()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if old.result is not null and (new.result, new.principal, new.cash, new.ends_at, new.started_at, new.final_total, new.pnl, new.return_percent, new.status)
    is distinct from (old.result, old.principal, old.cash, old.ends_at, old.started_at, old.final_total, old.pnl, old.return_percent, old.status) then
    raise exception 'a settled challenge cannot be changed' using errcode = 'FC003';
  end if;
  if (new.principal, new.weeks, new.markets, new.started_at, new.ends_at, new.user_id) is distinct from (old.principal, old.weeks, old.markets, old.started_at, old.ends_at, old.user_id) then
    raise exception 'challenge terms cannot be changed' using errcode = 'FC003';
  end if;
  return new;
end;
$$;
create trigger finance_challenges_settled_frozen before update on public.finance_challenges
  for each row execute function public.finance_challenges_settled_frozen();

alter table public.finance_challenges enable row level security;
alter table public.finance_challenge_trades enable row level security;
revoke all on table public.finance_challenges, public.finance_challenge_trades from public, anon, authenticated, service_role;
revoke all on sequence public.finance_challenge_trades_seq_seq from public, anon, authenticated, service_role;
grant select, insert, update on table public.finance_challenges to service_role;
grant select, insert on table public.finance_challenge_trades to service_role;
create policy deny_direct_client_access on public.finance_challenges as restrictive for all to anon, authenticated using (false) with check (false);
create policy deny_direct_client_access on public.finance_challenge_trades as restrictive for all to anon, authenticated using (false) with check (false);

-- Shares of one stock held now, from the ledger.
create function public.finance_challenge_held(target uuid, stock_market text, stock_exchange text, stock_symbol text)
returns numeric
language sql stable security invoker
set search_path = ''
as $$
  select coalesce(sum(case when t.side = 'buy' then t.quantity else -t.quantity end), 0)
  from public.finance_challenge_trades t
  where t.challenge_id = target and t.market = stock_market and t.exchange = stock_exchange and t.symbol = stock_symbol;
$$;

-- Open positions of a challenge: what a final valuation has to price.
create function public.finance_challenge_positions(target uuid)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('market', p.market, 'exchange', p.exchange, 'symbol', p.symbol, 'currency', p.currency, 'quantity', p.held)
    order by p.market, p.symbol), '[]'::jsonb)
  from (select t.market, t.exchange, t.symbol, max(t.currency) as currency,
      sum(case when t.side = 'buy' then t.quantity else -t.quantity end) as held
    from public.finance_challenge_trades t where t.challenge_id = target
    group by t.market, t.exchange, t.symbol
    having sum(case when t.side = 'buy' then t.quantity else -t.quantity end) > 0) p;
$$;

-- The challenge with its trades. Status is read as stored; the function that moves it past its end is finance_challenge_due.
create function public.finance_challenge_state(target uuid, with_trades boolean default true)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select jsonb_build_object('id', c.id, 'weeks', c.weeks, 'markets', c.markets, 'principal', c.principal, 'cash', c.cash,
    'firstWeek', c.first_week, 'startedAt', c.started_at, 'endsAt', c.ends_at, 'status', c.status, 'revision', c.revision,
    'abandonedAt', c.abandoned_at, 'settledAt', c.settled_at, 'result', c.result, 'finalStockValue', c.final_stock_value, 'finalTotal', c.final_total,
    'pnl', c.pnl, 'returnPercent', c.return_percent, 'tradeCount', coalesce(c.trade_count, (select count(*) from public.finance_challenge_trades t where t.challenge_id = c.id)),
    'serverTime', now(),
    'trades', case when with_trades then coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'market', t.market, 'exchange', t.exchange, 'symbol', t.symbol,
      'name', t.name, 'side', t.side, 'quantity', t.quantity, 'price', t.price, 'currency', t.currency, 'fee', t.fee, 'tax', t.tax, 'amountKrw', t.amount_krw,
      'fxRate', t.fx_rate, 'fxDate', t.fx_date, 'fxSource', t.fx_source, 'priceSource', t.price_source, 'priceObservedAt', t.price_observed_at,
      'executedAt', t.executed_at, 'memo', t.memo) order by t.seq)
      from public.finance_challenge_trades t where t.challenge_id = c.id), '[]'::jsonb) else '[]'::jsonb end)
  from public.finance_challenges c where c.id = target;
$$;

-- Moves a running challenge whose end has passed to 'finalizing' (new trades are refused from the end instant on, with or
-- without this), and lists what is waiting for a final valuation: ended ones after a short wait for the closing prices,
-- abandoned ones at once.
create function public.finance_challenge_due(settle_after interval default interval '10 minutes')
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  picked uuid[];
  listed jsonb;
begin
  update public.finance_challenges c set status = 'finalizing', revision = c.revision + 1, updated_at = now()
  where c.status = 'active' and c.ends_at <= now();
  select array_agg(p.id) into picked from (
    select x.id from public.finance_challenges x
    where (x.status = 'finalizing' and x.ends_at + settle_after <= now()) or (x.status = 'abandoned' and x.result is null)
    order by x.settle_tried_at nulls first, x.ends_at limit 50 for update skip locked) p;
  update public.finance_challenges c set settle_tried_at = now() where c.id = any(picked);
  select jsonb_agg(jsonb_build_object('id', m.id, 'status', m.status, 'endsAt', m.ends_at, 'abandonedAt', m.abandoned_at,
    'valueAt', case when m.status = 'abandoned' then m.abandoned_at else m.ends_at end, 'cash', m.cash,
    'positions', public.finance_challenge_positions(m.id)) order by m.ends_at) into listed
  from public.finance_challenges m where m.id = any(picked);
  return coalesce(listed, '[]'::jsonb);
end;
$$;

-- All of a member's challenges: the running one in full, finished ones as summaries (trades come with finance_challenge_detail).
create function public.finance_challenge_read(member_id uuid)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare running uuid;
begin
  update public.finance_challenges c set status = 'finalizing', revision = c.revision + 1, updated_at = now()
  where c.user_id = member_id and c.status = 'active' and c.ends_at <= now();
  select c.id into running from public.finance_challenges c where c.user_id = member_id and c.status in ('active', 'finalizing');
  return jsonb_build_object('current', case when running is null then null else public.finance_challenge_state(running) end,
    'history', coalesce((select jsonb_agg(public.finance_challenge_state(h.id, false) order by h.started_at desc)
      from (select c.id, c.started_at from public.finance_challenges c where c.user_id = member_id and c.status in ('completed', 'abandoned')
        order by c.started_at desc limit 50) h), '[]'::jsonb));
end;
$$;

create function public.finance_challenge_detail(member_id uuid, target uuid)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select public.finance_challenge_state(c.id) from public.finance_challenges c where c.id = target and c.user_id = member_id;
$$;

-- Joins: one running challenge per member. The API computed ends_at from the exchange calendar; the checks here only bound it.
create function public.finance_challenge_join(member_id uuid, request uuid, weeks integer, markets text, amount numeric, first_week date, ends timestamptz)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  previous public.finance_challenges;
  created uuid;
begin
  if request is null or weeks is null or markets is null or amount is null or first_week is null or ends is null
    or weeks not in (1, 2, 4) or markets not in ('KR', 'US', 'KR_US')
    or amount not in (100000, 300000, 500000, 1000000, 5000000, 10000000, 30000000, 50000000, 100000000) then
    return jsonb_build_object('error', 'INVALID_CHALLENGE');
  end if;
  if not exists (select 1 from public.finance_members m where m.user_id = member_id) then
    return jsonb_build_object('error', 'INVALID_CHALLENGE');
  end if;
  -- A repeat of the join that already went through returns it; the same request with other terms is refused.
  select * into previous from public.finance_challenges c where c.user_id = member_id and c.request_id = request;
  if found then
    if (previous.weeks, previous.markets, previous.principal) is distinct from (weeks, markets, amount) then
      return jsonb_build_object('error', 'REQUEST_REUSED');
    end if;
    return jsonb_build_object('challenge', public.finance_challenge_state(previous.id));
  end if;
  if ends <= now() + interval '1 minute' or ends > now() + interval '45 days' then
    return jsonb_build_object('error', 'PERIOD_UNAVAILABLE');
  end if;
  -- Lock the member's running challenge, if any, so a finishing one is not replaced half-way.
  if exists (select 1 from public.finance_challenges c where c.user_id = member_id and c.status in ('active', 'finalizing')) then
    return jsonb_build_object('error', 'ALREADY_RUNNING');
  end if;
  begin
    insert into public.finance_challenges (user_id, request_id, weeks, markets, principal, cash, first_week, ends_at)
    values (member_id, request, weeks, markets, amount, amount, first_week, ends) returning id into created;
  exception when unique_violation then
    return jsonb_build_object('error', 'ALREADY_RUNNING');
  end;
  return jsonb_build_object('challenge', public.finance_challenge_state(created));
end;
$$;

-- One market fill. `fill` is built by the server from a validated quote; every rule that protects the ledger is checked
-- here again against the database clock and the locked rows, so no request can overspend cash or shares.
create function public.finance_challenge_trade(member_id uuid, target uuid, request uuid, fill jsonb)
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
  exception when data_exception then
    return jsonb_build_object('error', 'INVALID_TRADE');
  end;
  if request is null or v_market not in ('KR', 'US') or v_side not in ('buy', 'sell') or v_quantity is null or v_quantity <= 0 or v_price is null or v_price <= 0
    or v_observed is null or coalesce(v_exchange, '') = '' or coalesce(v_symbol, '') = ''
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
  -- The price must be one the server observed just now, never an old one.
  if v_observed < clock_timestamp() - interval '5 minutes' or v_observed > clock_timestamp() + interval '1 minute' then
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
    if v_amount > owned.cash then
      return jsonb_build_object('error', 'INSUFFICIENT_CASH');
    end if;
  else
    v_held := public.finance_challenge_held(target, v_market, v_exchange, v_symbol);
    if v_quantity > v_held then
      return jsonb_build_object('error', 'OVERSELL', 'symbol', v_symbol);
    end if;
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

-- Gives up a running challenge: trading stops at once, every record stays, other accounts are untouched.
create function public.finance_challenge_abandon(member_id uuid, target uuid, expected integer)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare owned public.finance_challenges;
begin
  select * into owned from public.finance_challenges c where c.id = target and c.user_id = member_id for update;
  if not found then
    return jsonb_build_object('error', 'CHALLENGE_NOT_FOUND');
  end if;
  if owned.status = 'abandoned' then
    return jsonb_build_object('challenge', public.finance_challenge_state(target));
  end if;
  if owned.status <> 'active' or clock_timestamp() >= owned.ends_at then
    return jsonb_build_object('error', 'CHALLENGE_ENDED');
  end if;
  if expected is distinct from owned.revision then
    return jsonb_build_object('error', 'REVISION_CONFLICT');
  end if;
  update public.finance_challenges c set status = 'abandoned', abandoned_at = clock_timestamp(), revision = c.revision + 1, updated_at = now() where c.id = target;
  return jsonb_build_object('challenge', public.finance_challenge_state(target));
end;
$$;

-- Fixes the result once. `valuation` carries a price (with trading day and source) for every open position and, with a
-- dollar position, the KRW/USD rate. The totals are computed here from the ledger, so a caller cannot state a result.
create function public.finance_challenge_settle(target uuid, valuation jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  owned public.finance_challenges;
  pos jsonb;
  quote jsonb;
  stock_value numeric(28, 8) := 0;
  rate numeric(20, 8) := nullif(valuation #>> '{fx,rate}', '')::numeric(20, 8);
  price numeric(20, 8);
  priced jsonb := '[]'::jsonb;
  total numeric(28, 8);
  trades integer;
begin
  select * into owned from public.finance_challenges c where c.id = target for update;
  if not found then
    return jsonb_build_object('error', 'CHALLENGE_NOT_FOUND');
  end if;
  if owned.result is not null then
    return jsonb_build_object('challenge', public.finance_challenge_state(target));
  end if;
  if owned.status = 'active' and now() >= owned.ends_at then
    update public.finance_challenges c set status = 'finalizing' where c.id = target;
    owned.status := 'finalizing';
  end if;
  if owned.status not in ('finalizing', 'abandoned') then
    return jsonb_build_object('error', 'NOT_ENDED');
  end if;
  for pos in select * from jsonb_array_elements(public.finance_challenge_positions(target)) loop
    select q into quote from jsonb_array_elements(coalesce(valuation -> 'prices', '[]'::jsonb)) q
      where q ->> 'market' = pos ->> 'market' and q ->> 'exchange' = pos ->> 'exchange' and q ->> 'symbol' = pos ->> 'symbol' limit 1;
    price := nullif(quote ->> 'price', '')::numeric(20, 8);
    if quote is null or price is null or price <= 0 or coalesce(quote ->> 'tradingDate', '') = '' or coalesce(quote ->> 'source', '') = ''
      or quote ->> 'currency' is distinct from pos ->> 'currency' then
      return jsonb_build_object('error', 'VALUATION_INCOMPLETE', 'symbol', pos ->> 'symbol');
    end if;
    if pos ->> 'currency' = 'USD' and (rate is null or rate <= 0 or coalesce(valuation #>> '{fx,date}', '') = '') then
      return jsonb_build_object('error', 'VALUATION_INCOMPLETE', 'symbol', 'USD/KRW');
    end if;
    stock_value := stock_value + (pos ->> 'quantity')::numeric * price * case when pos ->> 'currency' = 'USD' then rate else 1 end;
    priced := priced || jsonb_build_array(pos || jsonb_build_object('price', price, 'tradingDate', quote ->> 'tradingDate', 'source', quote ->> 'source',
      'basis', coalesce(quote ->> 'basis', 'close'), 'observedAt', quote ->> 'observedAt'));
  end loop;
  total := owned.cash + stock_value;
  select count(*) into trades from public.finance_challenge_trades t where t.challenge_id = target;
  update public.finance_challenges c set
    status = case when c.status = 'abandoned' then 'abandoned' else 'completed' end,
    settled_at = now(), revision = c.revision + 1, updated_at = now(),
    final_stock_value = stock_value, final_total = total, pnl = total - c.principal,
    return_percent = round((total - c.principal) / c.principal * 100, 4), trade_count = trades,
    result = jsonb_build_object('positions', priced, 'fx', case when valuation ? 'fx' then valuation -> 'fx' else null end,
      'cash', c.cash, 'valueAt', case when c.status = 'abandoned' then c.abandoned_at else c.ends_at end, 'basis', 'server-valuation')
  where c.id = target;
  return jsonb_build_object('challenge', public.finance_challenge_state(target));
end;
$$;

revoke all on function public.finance_challenge_trades_frozen() from public, anon, authenticated, service_role;
revoke all on function public.finance_challenges_settled_frozen() from public, anon, authenticated, service_role;
revoke all on function public.finance_challenge_held(uuid, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.finance_challenge_positions(uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_challenge_state(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.finance_challenge_due(interval) from public, anon, authenticated, service_role;
revoke all on function public.finance_challenge_read(uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_challenge_detail(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_challenge_join(uuid, uuid, integer, text, numeric, date, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.finance_challenge_trade(uuid, uuid, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.finance_challenge_abandon(uuid, uuid, integer) from public, anon, authenticated, service_role;
revoke all on function public.finance_challenge_settle(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.finance_challenge_held(uuid, text, text, text) to service_role;
grant execute on function public.finance_challenge_positions(uuid) to service_role;
grant execute on function public.finance_challenge_state(uuid, boolean) to service_role;
grant execute on function public.finance_challenge_due(interval) to service_role;
grant execute on function public.finance_challenge_read(uuid) to service_role;
grant execute on function public.finance_challenge_detail(uuid, uuid) to service_role;
grant execute on function public.finance_challenge_join(uuid, uuid, integer, text, numeric, date, timestamptz) to service_role;
grant execute on function public.finance_challenge_trade(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.finance_challenge_abandon(uuid, uuid, integer) to service_role;
grant execute on function public.finance_challenge_settle(uuid, jsonb) to service_role;
commit;
