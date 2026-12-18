-- Paper auto-trading (v3.25): a server-run practice account that follows the backtest's strategy rules.
-- PREPARED ONLY. Do not apply to production without explicit approval. Rollback: ops/supabase/autotrade/rollback-202612220001.sql
-- Apply after 202612210001 and BEFORE the v3.25 API.
-- Adds four new tables and finance_auto_* functions. No existing table, column, row or function is changed or read.
-- Server-only like every finance table: RLS on, no client grants, restrictive deny policy for anon/authenticated, service_role
-- works through SECURITY INVOKER functions. Nothing here talks to a broker: every figure is a practice figure.
--
-- Model: the strategy runner decides (signal on a confirmed close, order for the NEXT session's open); the database is the
-- only place that moves practice cash or shares, and it re-checks everything that must hold even if the runner is wrong:
--  - one account row lock per change; a paused or stopped account cannot plan or fill (emergency stop takes effect at once),
--  - an order is unique per (account, signal day, symbol, side), so a restart or a second runner cannot place or fill twice,
--  - cash never goes negative, a position never exceeds the per-symbol cap, holdings never exceed the account's limit,
--  - amounts are computed here from the account's own fee settings, not taken from the caller.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $$
begin
  if to_regclass('public.finance_members') is null or to_regclass('public.finance_orders') is null then
    raise exception 'Apply the earlier finance migrations first (through 202612210001)';
  end if;
  if to_regclass('public.finance_auto_accounts') is not null then
    raise exception 'finance_auto_accounts already exists';
  end if;
end;
$$;

create table public.finance_auto_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.finance_members(user_id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  market text not null check (market in ('KR', 'US')),
  currency text not null,
  -- dry_run records signals and expected orders only; paper moves practice cash and shares.
  mode text not null default 'dry_run' check (mode in ('dry_run', 'paper')),
  -- A new account never runs by itself: it starts paused.
  status text not null default 'paused' check (status in ('running', 'paused', 'stopped')),
  strategies text[] not null check (cardinality(strategies) between 1 and 7
    and strategies <@ array['uptrend', 'reversal', 'pullback', 'volume', 'breakout', 'oversold', 'composite']::text[]),
  -- null: every stock the auto-discovery result lists; otherwise the chosen symbols only.
  symbols text[] check (symbols is null or (cardinality(symbols) between 1 and 100 and array_position(symbols, null) is null)),
  initial_cash numeric(28, 8) not null check (initial_cash > 0),
  cash numeric(28, 8) not null check (cash >= 0),
  max_per_symbol numeric(28, 8) not null check (max_per_symbol > 0),
  max_positions integer not null check (max_positions between 1 and 20),
  stop_loss_percent numeric(10, 4) check (stop_loss_percent between 0.5 and 50),
  take_profit_percent numeric(10, 4) check (take_profit_percent between 0.5 and 500),
  max_hold_days integer check (max_hold_days between 1 and 252),
  exit_on_release boolean not null default true,
  entry_mode text not null default 'new' check (entry_mode in ('new', 'met')),
  fee_buy_percent numeric(10, 4) not null default 0 check (fee_buy_percent between 0 and 5),
  fee_sell_percent numeric(10, 4) not null default 0 check (fee_sell_percent between 0 and 5),
  slip_buy_percent numeric(10, 4) not null default 0 check (slip_buy_percent between 0 and 5),
  slip_sell_percent numeric(10, 4) not null default 0 check (slip_sell_percent between 0 and 5),
  max_orders_per_day integer not null default 10 check (max_orders_per_day between 1 and 50),
  created_at timestamptz not null default clock_timestamp(),
  started_at timestamptz,
  stopped_at timestamptz,
  stop_reason text check (stop_reason ~ '^[A-Z_]{1,40}$'),
  last_run_at timestamptz,
  last_run jsonb,
  check ((market = 'KR' and currency = 'KRW') or (market = 'US' and currency = 'USD')),
  check ((status = 'stopped') = (stopped_at is not null)),
  check (mode = 'dry_run' or status <> 'running' or started_at is not null)
);
-- One live (running or paused) account per member and market.
create unique index finance_auto_accounts_live on public.finance_auto_accounts (user_id, market) where status <> 'stopped';
create index finance_auto_accounts_running on public.finance_auto_accounts (id) where status = 'running';

create table public.finance_auto_positions (
  account_id uuid not null references public.finance_auto_accounts(id) on delete cascade,
  symbol text not null check (symbol ~ '^[A-Z0-9._-]{1,32}$'),
  exchange text not null check (exchange ~ '^[A-Z0-9_-]{1,24}$'),
  name text check (char_length(name) between 1 and 120),
  quantity numeric(20, 8) not null check (quantity >= 1 and quantity = trunc(quantity)),
  avg_price numeric(20, 8) not null check (avg_price > 0),
  -- Cash paid for the position, fees included.
  cost numeric(28, 8) not null check (cost > 0),
  entry_date date not null,
  primary key (account_id, symbol)
);

-- Signals, expected orders, fills and held orders are one list:
--   simulated (dry run, never filled) | planned (waits for the next session's open) | filled | held (not executed, with the reason) | cancelled.
create table public.finance_auto_orders (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  account_id uuid not null references public.finance_auto_accounts(id) on delete cascade,
  market text not null check (market in ('KR', 'US')),
  exchange text not null check (exchange ~ '^[A-Z0-9_-]{1,24}$'),
  symbol text not null check (symbol ~ '^[A-Z0-9._-]{1,32}$'),
  name text check (char_length(name) between 1 and 120),
  side text not null check (side in ('buy', 'sell')),
  -- signal: entry; stop, take, release, hold-days: the exit rules of the backtest.
  reason text not null check (reason in ('signal', 'stop', 'take', 'release', 'hold-days')),
  signal_date date not null,
  signal_close numeric(20, 8) not null check (signal_close > 0),
  status text not null check (status in ('simulated', 'planned', 'filled', 'held', 'cancelled')),
  hold_reason text check (hold_reason ~ '^[A-Z_]{1,40}$'),
  -- A buy is planned with a budget; the quantity is fixed at the fill from the real open (as the backtest does).
  budget numeric(28, 8) check (budget > 0),
  quantity numeric(20, 8) check (quantity >= 1 and quantity = trunc(quantity)),
  fill_date date,
  fill_price numeric(20, 8) check (fill_price > 0),
  fill_quantity numeric(20, 8) check (fill_quantity >= 1),
  -- Cash that left (buy, fee included) or arrived (sell, fee and tax deducted).
  amount numeric(28, 8) check (amount > 0),
  tax_percent numeric(10, 4) check (tax_percent between 0 and 5),
  pnl numeric(28, 8),
  -- Fill price against the close the signal was judged on, in percent.
  gap_percent numeric(14, 6),
  created_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz,
  unique (account_id, signal_date, symbol, side),
  check ((status = 'filled') = (num_nulls(fill_date, fill_price, fill_quantity, amount, gap_percent) = 0)),
  check (status <> 'held' or hold_reason is not null),
  check ((status in ('simulated', 'planned')) = (closed_at is null)),
  check (fill_date is null or fill_date > signal_date)
);
create index finance_auto_orders_account on public.finance_auto_orders (account_id, seq desc);
create index finance_auto_orders_planned on public.finance_auto_orders (account_id) where status = 'planned';

create table public.finance_auto_valuations (
  account_id uuid not null references public.finance_auto_accounts(id) on delete cascade,
  day date not null,
  cash numeric(28, 8) not null check (cash >= 0),
  positions_value numeric(28, 8) not null check (positions_value >= 0),
  equity numeric(28, 8) not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (account_id, day)
);

-- A closed order stays as it ended; a planned or simulated one may only close. Its terms never change.
create function public.finance_auto_orders_guard()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if old.status not in ('planned', 'simulated') then
    raise exception 'a closed order cannot be changed' using errcode = 'FA001';
  end if;
  if old.status = 'simulated' and new.status <> 'simulated' and new.status <> 'cancelled' then
    raise exception 'a simulated order cannot be executed' using errcode = 'FA001';
  end if;
  if (new.account_id, new.market, new.exchange, new.symbol, new.side, new.reason, new.signal_date, new.signal_close, new.budget)
    is distinct from (old.account_id, old.market, old.exchange, old.symbol, old.side, old.reason, old.signal_date, old.signal_close, old.budget) then
    raise exception 'order terms cannot be changed' using errcode = 'FA001';
  end if;
  return new;
end;
$$;
create trigger finance_auto_orders_guard before update on public.finance_auto_orders
  for each row execute function public.finance_auto_orders_guard();

-- Valuations and a stopped account's configuration are history.
create function public.finance_auto_valuations_guard()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  raise exception 'a valuation cannot be changed' using errcode = 'FA001';
end;
$$;
create trigger finance_auto_valuations_guard before update on public.finance_auto_valuations
  for each row execute function public.finance_auto_valuations_guard();

create function public.finance_auto_accounts_guard()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
begin
  if old.status = 'stopped' then
    raise exception 'a stopped account cannot be changed' using errcode = 'FA001';
  end if;
  if (new.user_id, new.market, new.currency, new.initial_cash, new.strategies, new.symbols, new.max_per_symbol, new.max_positions,
      new.stop_loss_percent, new.take_profit_percent, new.max_hold_days, new.exit_on_release, new.entry_mode,
      new.fee_buy_percent, new.fee_sell_percent, new.slip_buy_percent, new.slip_sell_percent, new.max_orders_per_day)
    is distinct from (old.user_id, old.market, old.currency, old.initial_cash, old.strategies, old.symbols, old.max_per_symbol, old.max_positions,
      old.stop_loss_percent, old.take_profit_percent, old.max_hold_days, old.exit_on_release, old.entry_mode,
      old.fee_buy_percent, old.fee_sell_percent, old.slip_buy_percent, old.slip_sell_percent, old.max_orders_per_day) then
    raise exception 'account settings cannot be changed' using errcode = 'FA001';
  end if;
  return new;
end;
$$;
create trigger finance_auto_accounts_guard before update on public.finance_auto_accounts
  for each row execute function public.finance_auto_accounts_guard();

alter table public.finance_auto_accounts enable row level security;
alter table public.finance_auto_positions enable row level security;
alter table public.finance_auto_orders enable row level security;
alter table public.finance_auto_valuations enable row level security;
revoke all on table public.finance_auto_accounts, public.finance_auto_positions, public.finance_auto_orders, public.finance_auto_valuations
  from public, anon, authenticated, service_role;
revoke all on sequence public.finance_auto_orders_seq_seq from public, anon, authenticated, service_role;
grant select, insert, update on table public.finance_auto_accounts to service_role;
grant select, insert, update, delete on table public.finance_auto_positions to service_role;
grant select, insert, update on table public.finance_auto_orders to service_role;
grant select, insert on table public.finance_auto_valuations to service_role;
create policy deny_direct_client_access on public.finance_auto_accounts as restrictive for all to anon, authenticated using (false) with check (false);
create policy deny_direct_client_access on public.finance_auto_positions as restrictive for all to anon, authenticated using (false) with check (false);
create policy deny_direct_client_access on public.finance_auto_orders as restrictive for all to anon, authenticated using (false) with check (false);
create policy deny_direct_client_access on public.finance_auto_valuations as restrictive for all to anon, authenticated using (false) with check (false);

-- One account as the API shows it: settings, holdings, the latest orders and valuations.
create function public.finance_auto_json(a public.finance_auto_accounts)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'id', a.id, 'name', a.name, 'market', a.market, 'currency', a.currency, 'mode', a.mode, 'status', a.status,
    'strategies', to_jsonb(a.strategies), 'symbols', to_jsonb(a.symbols),
    'initialCash', a.initial_cash, 'cash', a.cash, 'maxPerSymbol', a.max_per_symbol, 'maxPositions', a.max_positions,
    'stopLossPercent', a.stop_loss_percent, 'takeProfitPercent', a.take_profit_percent, 'maxHoldDays', a.max_hold_days,
    'exitOnRelease', a.exit_on_release, 'entryMode', a.entry_mode,
    'feeBuyPercent', a.fee_buy_percent, 'feeSellPercent', a.fee_sell_percent, 'slipBuyPercent', a.slip_buy_percent, 'slipSellPercent', a.slip_sell_percent,
    'maxOrdersPerDay', a.max_orders_per_day, 'createdAt', a.created_at, 'startedAt', a.started_at, 'stoppedAt', a.stopped_at,
    'stopReason', a.stop_reason, 'lastRunAt', a.last_run_at, 'lastRun', a.last_run,
    'positions', coalesce((select jsonb_agg(jsonb_build_object('symbol', p.symbol, 'exchange', p.exchange, 'name', p.name, 'quantity', p.quantity,
      'avgPrice', p.avg_price, 'cost', p.cost, 'entryDate', p.entry_date) order by p.symbol)
      from public.finance_auto_positions p where p.account_id = a.id), '[]'::jsonb),
    'orders', coalesce((select jsonb_agg(to_jsonb(o) - 'account_id' - 'seq' order by o.seq desc)
      from (select * from public.finance_auto_orders where account_id = a.id order by seq desc limit 100) o), '[]'::jsonb),
    'valuations', coalesce((select jsonb_agg(jsonb_build_object('day', v.day, 'cash', v.cash, 'positionsValue', v.positions_value, 'equity', v.equity) order by v.day)
      from (select * from public.finance_auto_valuations where account_id = a.id order by day desc limit 260) v), '[]'::jsonb)
  )
$$;

create function public.finance_auto_create(member_id uuid, spec jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  made public.finance_auto_accounts;
  stock_market text := spec->>'market';
begin
  if not exists (select 1 from public.finance_members m where m.user_id = member_id and m.status = 'approved') then
    return jsonb_build_object('error', 'MEMBER_NOT_FOUND');
  end if;
  begin
    insert into public.finance_auto_accounts (user_id, name, market, currency, strategies, symbols, initial_cash, cash, max_per_symbol, max_positions,
      stop_loss_percent, take_profit_percent, max_hold_days, exit_on_release, entry_mode,
      fee_buy_percent, fee_sell_percent, slip_buy_percent, slip_sell_percent, max_orders_per_day)
    values (member_id, spec->>'name', stock_market, case stock_market when 'KR' then 'KRW' when 'US' then 'USD' end,
      array(select jsonb_array_elements_text(spec->'strategies')),
      case when jsonb_typeof(spec->'symbols') = 'array' then array(select jsonb_array_elements_text(spec->'symbols')) end,
      (spec->>'initialCash')::numeric, (spec->>'initialCash')::numeric, (spec->>'maxPerSymbol')::numeric, (spec->>'maxPositions')::integer,
      (spec->>'stopLossPercent')::numeric, (spec->>'takeProfitPercent')::numeric, (spec->>'maxHoldDays')::integer,
      coalesce((spec->>'exitOnRelease')::boolean, true), coalesce(spec->>'entryMode', 'new'),
      coalesce((spec->>'feeBuyPercent')::numeric, 0), coalesce((spec->>'feeSellPercent')::numeric, 0),
      coalesce((spec->>'slipBuyPercent')::numeric, 0), coalesce((spec->>'slipSellPercent')::numeric, 0),
      coalesce((spec->>'maxOrdersPerDay')::integer, 10))
    returning * into made;
  exception
    when unique_violation then return jsonb_build_object('error', 'ACCOUNT_EXISTS');
    when check_violation or invalid_text_representation or invalid_parameter_value or numeric_value_out_of_range or not_null_violation
      then return jsonb_build_object('error', 'INVALID_ACCOUNT');
  end;
  return jsonb_build_object('account', public.finance_auto_json(made));
end;
$$;

create function public.finance_auto_list(member_id uuid)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select jsonb_build_object('accounts', coalesce(jsonb_agg(public.finance_auto_json(a) order by a.created_at desc), '[]'::jsonb))
  from public.finance_auto_accounts a where a.user_id = member_id
$$;

-- What the runner needs: running accounts only, with holdings and planned orders.
create function public.finance_auto_active()
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(public.finance_auto_json(a) || jsonb_build_object('userId', a.user_id,
    'planned', coalesce((select jsonb_agg(to_jsonb(o) - 'seq' order by o.seq) from public.finance_auto_orders o where o.account_id = a.id and o.status = 'planned'), '[]'::jsonb))
    order by a.created_at), '[]'::jsonb)
  from public.finance_auto_accounts a where a.status = 'running'
$$;

-- start | pause | halt (emergency) | stop | mode. Pausing, halting and stopping cancel the orders still waiting for a fill.
create function public.finance_auto_control(member_id uuid, target uuid, action text, new_mode text default null)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  a public.finance_auto_accounts;
begin
  select * into a from public.finance_auto_accounts where id = target and user_id = member_id for update;
  if not found then return jsonb_build_object('error', 'ACCOUNT_NOT_FOUND'); end if;
  if a.status = 'stopped' then return jsonb_build_object('error', 'ACCOUNT_STOPPED'); end if;
  if action = 'start' then
    if a.status = 'running' then return jsonb_build_object('account', public.finance_auto_json(a)); end if;
    update public.finance_auto_accounts set status = 'running', started_at = coalesce(started_at, clock_timestamp()), stop_reason = null where id = a.id;
  elsif action in ('pause', 'halt', 'stop') then
    update public.finance_auto_orders set status = 'cancelled', hold_reason = case action when 'halt' then 'EMERGENCY_STOP' when 'stop' then 'ACCOUNT_STOPPED' else 'PAUSED' end,
      closed_at = clock_timestamp()
      where account_id = a.id and status = 'planned';
    if action = 'stop' then
      update public.finance_auto_accounts set status = 'stopped', stopped_at = clock_timestamp(), stop_reason = 'STOPPED_BY_OWNER' where id = a.id;
    else
      update public.finance_auto_accounts set status = 'paused', stop_reason = case action when 'halt' then 'EMERGENCY_STOP' else null end where id = a.id;
    end if;
  elsif action = 'mode' then
    if a.status = 'running' then return jsonb_build_object('error', 'ACCOUNT_RUNNING'); end if;
    if new_mode not in ('dry_run', 'paper') then return jsonb_build_object('error', 'INVALID_ACCOUNT'); end if;
    update public.finance_auto_accounts set mode = new_mode where id = a.id;
  else
    return jsonb_build_object('error', 'INVALID_ACCOUNT');
  end if;
  select * into a from public.finance_auto_accounts where id = target;
  return jsonb_build_object('account', public.finance_auto_json(a));
end;
$$;

-- The runner's orders for one signal day. Idempotent: an order already recorded for (account, day, symbol, side) is left as it is.
-- plans: [{ exchange, symbol, name, side, reason, signalDate, signalClose, budget }]; run: what the screen shows as the last pass.
create function public.finance_auto_plan(target uuid, plans jsonb, run jsonb default null)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  a public.finance_auto_accounts;
  item jsonb;
  held public.finance_auto_positions;
  signal_day date;
  reserved numeric;
  placed integer := 0;
  declined jsonb := '[]'::jsonb;
  decline text;
  new_status text;
  inserted integer;
begin
  select * into a from public.finance_auto_accounts where id = target for update;
  if not found then return jsonb_build_object('error', 'ACCOUNT_NOT_FOUND'); end if;
  if a.status <> 'running' then return jsonb_build_object('error', 'ACCOUNT_NOT_RUNNING'); end if;
  new_status := case a.mode when 'paper' then 'planned' else 'simulated' end;
  for item in select * from jsonb_array_elements(coalesce(plans, '[]'::jsonb)) loop
    signal_day := (item->>'signalDate')::date;
    decline := null;
    select * into held from public.finance_auto_positions p where p.account_id = a.id and p.symbol = item->>'symbol';
    if exists (select 1 from public.finance_auto_orders o where o.account_id = a.id and o.signal_date = signal_day and o.symbol = item->>'symbol' and o.side = item->>'side') then
      continue;
    end if;
    if (select count(*) from public.finance_auto_orders o where o.account_id = a.id and o.signal_date = signal_day and o.status <> 'cancelled') >= a.max_orders_per_day then
      decline := 'DAILY_ORDER_LIMIT';
    elsif item->>'side' = 'buy' then
      select coalesce(sum(o.budget), 0) into reserved from public.finance_auto_orders o where o.account_id = a.id and o.status = 'planned' and o.side = 'buy';
      if held.symbol is not null then decline := 'ALREADY_HELD';
      elsif (item->>'budget')::numeric > a.max_per_symbol then decline := 'SYMBOL_LIMIT';
      elsif a.mode = 'paper' and (item->>'budget')::numeric > a.cash - reserved then decline := 'INSUFFICIENT_CASH';
      elsif a.mode = 'dry_run' and (item->>'budget')::numeric > a.cash then decline := 'INSUFFICIENT_CASH';
      elsif a.mode = 'paper' and (select count(*) from public.finance_auto_positions p where p.account_id = a.id)
        + (select count(*) from public.finance_auto_orders o where o.account_id = a.id and o.status = 'planned' and o.side = 'buy') >= a.max_positions then
        decline := 'POSITION_LIMIT';
      end if;
    else
      if held.symbol is null then decline := 'NOT_HELD'; end if;
    end if;
    if decline is not null then
      declined := declined || jsonb_build_object('symbol', item->>'symbol', 'side', item->>'side', 'reason', decline);
      continue;
    end if;
    insert into public.finance_auto_orders (account_id, market, exchange, symbol, name, side, reason, signal_date, signal_close, status, budget, quantity)
    values (a.id, a.market, item->>'exchange', item->>'symbol', item->>'name', item->>'side', item->>'reason', signal_day,
      (item->>'signalClose')::numeric, new_status, case when item->>'side' = 'buy' then (item->>'budget')::numeric end,
      case when item->>'side' = 'sell' then held.quantity end)
    on conflict (account_id, signal_date, symbol, side) do nothing;
    get diagnostics inserted = row_count;
    placed := placed + inserted;
  end loop;
  if run is not null then
    update public.finance_auto_accounts set last_run_at = clock_timestamp(), last_run = run where id = a.id;
  end if;
  return jsonb_build_object('placed', placed, 'declined', declined);
end;
$$;

-- Fills one planned order at the given price (the session's open, slippage included by the runner). Idempotent: a filled order
-- answers as it is. Cash, fees and the position are decided here, inside one transaction with the account row locked.
-- fill: { date, price, taxPercent }. A buy's quantity is the most whole shares the budget, the cash and the symbol cap allow.
create function public.finance_auto_fill(target uuid, fill jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  o public.finance_auto_orders;
  a public.finance_auto_accounts;
  p public.finance_auto_positions;
  price numeric := (fill->>'price')::numeric;
  day date := (fill->>'date')::date;
  tax numeric := coalesce((fill->>'taxPercent')::numeric, 0);
  shares numeric;
  money numeric;
  cap numeric;
begin
  select * into o from public.finance_auto_orders where id = target;
  if not found then return jsonb_build_object('error', 'ORDER_NOT_FOUND'); end if;
  select * into a from public.finance_auto_accounts where id = o.account_id for update;
  select * into o from public.finance_auto_orders where id = target for update;
  if o.status = 'filled' then return jsonb_build_object('order', to_jsonb(o) - 'seq'); end if;
  if o.status <> 'planned' then return jsonb_build_object('error', 'ORDER_CLOSED'); end if;
  if a.status <> 'running' or a.mode <> 'paper' then return jsonb_build_object('error', 'ACCOUNT_NOT_RUNNING'); end if;
  if price is null or price <= 0 or day is null or day <= o.signal_date or tax < 0 or tax > 5 then return jsonb_build_object('error', 'INVALID_FILL'); end if;
  select * into p from public.finance_auto_positions where account_id = a.id and symbol = o.symbol for update;
  if o.side = 'buy' then
    if found then return jsonb_build_object('error', 'ALREADY_HELD'); end if;
    if (select count(*) from public.finance_auto_positions x where x.account_id = a.id) >= a.max_positions then return jsonb_build_object('error', 'POSITION_LIMIT'); end if;
    cap := least(o.budget, a.max_per_symbol, a.cash);
    shares := floor(cap / (price * (1 + a.fee_buy_percent / 100)));
    if shares < 1 then return jsonb_build_object('error', 'INSUFFICIENT_CASH'); end if;
    money := shares * price * (1 + a.fee_buy_percent / 100);
    update public.finance_auto_accounts set cash = cash - money where id = a.id;
    insert into public.finance_auto_positions (account_id, symbol, exchange, name, quantity, avg_price, cost, entry_date)
      values (a.id, o.symbol, o.exchange, o.name, shares, price, money, day);
    update public.finance_auto_orders set status = 'filled', quantity = shares, fill_date = day, fill_price = price, fill_quantity = shares, amount = money,
      tax_percent = null, gap_percent = (price / o.signal_close - 1) * 100, closed_at = clock_timestamp() where id = o.id;
  else
    if not found then return jsonb_build_object('error', 'OVERSELL'); end if;
    shares := p.quantity;
    money := shares * price * (1 - a.fee_sell_percent / 100 - tax / 100);
    if money <= 0 then return jsonb_build_object('error', 'INVALID_FILL'); end if;
    update public.finance_auto_accounts set cash = cash + money where id = a.id;
    delete from public.finance_auto_positions where account_id = a.id and symbol = o.symbol;
    update public.finance_auto_orders set status = 'filled', quantity = shares, fill_date = day, fill_price = price, fill_quantity = shares, amount = money,
      tax_percent = tax, pnl = money - p.cost, gap_percent = (price / o.signal_close - 1) * 100, closed_at = clock_timestamp() where id = o.id;
  end if;
  select * into o from public.finance_auto_orders where id = target;
  return jsonb_build_object('order', to_jsonb(o) - 'seq');
end;
$$;

-- A planned order that cannot be executed (a halted stock, a missing price, no cash): closed as held, with the reason.
create function public.finance_auto_hold(target uuid, hold_code text)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  o public.finance_auto_orders;
begin
  if hold_code is null or hold_code !~ '^[A-Z_]{1,40}$' then return jsonb_build_object('error', 'INVALID_FILL'); end if;
  select * into o from public.finance_auto_orders where id = target for update;
  if not found then return jsonb_build_object('error', 'ORDER_NOT_FOUND'); end if;
  if o.status = 'held' then return jsonb_build_object('order', to_jsonb(o) - 'seq'); end if;
  if o.status <> 'planned' then return jsonb_build_object('error', 'ORDER_CLOSED'); end if;
  update public.finance_auto_orders set status = 'held', hold_reason = hold_code, closed_at = clock_timestamp() where id = o.id returning * into o;
  return jsonb_build_object('order', to_jsonb(o) - 'seq');
end;
$$;

-- The account's value at the close of `valuation_day`, from the closes the runner read. Written once per day; refused when a fill dated
-- after that day already exists (the state would not be the state of that day).
create function public.finance_auto_value(target uuid, valuation_day date, holdings_value numeric, expected_cash numeric)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  a public.finance_auto_accounts;
begin
  select * into a from public.finance_auto_accounts where id = target for update;
  if not found then return jsonb_build_object('error', 'ACCOUNT_NOT_FOUND'); end if;
  if a.status = 'stopped' or holdings_value is null or holdings_value < 0 or expected_cash is null then return jsonb_build_object('error', 'INVALID_FILL'); end if;
  -- The holdings value was read against the cash the runner saw; if a fill moved the cash since, the pair would not be one state.
  if a.cash <> expected_cash then return jsonb_build_object('error', 'STALE_DAY'); end if;
  if exists (select 1 from public.finance_auto_orders o where o.account_id = a.id and o.status = 'filled' and o.fill_date > valuation_day) then
    return jsonb_build_object('error', 'STALE_DAY');
  end if;
  insert into public.finance_auto_valuations (account_id, day, cash, positions_value, equity)
    values (a.id, valuation_day, a.cash, holdings_value, a.cash + holdings_value)
    on conflict (account_id, day) do nothing;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.finance_auto_orders_guard() from public, anon, authenticated, service_role;
revoke all on function public.finance_auto_valuations_guard() from public, anon, authenticated, service_role;
revoke all on function public.finance_auto_accounts_guard() from public, anon, authenticated, service_role;
revoke all on function public.finance_auto_json(public.finance_auto_accounts) from public, anon, authenticated, service_role;
revoke all on function public.finance_auto_create(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.finance_auto_list(uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_auto_active() from public, anon, authenticated, service_role;
revoke all on function public.finance_auto_control(uuid, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.finance_auto_plan(uuid, jsonb, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.finance_auto_fill(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.finance_auto_hold(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.finance_auto_value(uuid, date, numeric, numeric) from public, anon, authenticated, service_role;
grant execute on function public.finance_auto_json(public.finance_auto_accounts) to service_role;
grant execute on function public.finance_auto_create(uuid, jsonb) to service_role;
grant execute on function public.finance_auto_list(uuid) to service_role;
grant execute on function public.finance_auto_active() to service_role;
grant execute on function public.finance_auto_control(uuid, uuid, text, text) to service_role;
grant execute on function public.finance_auto_plan(uuid, jsonb, jsonb) to service_role;
grant execute on function public.finance_auto_fill(uuid, jsonb) to service_role;
grant execute on function public.finance_auto_hold(uuid, text) to service_role;
grant execute on function public.finance_auto_value(uuid, date, numeric, numeric) to service_role;

commit;
