-- Rollback of 202612210001. It restores the two replaced functions and removes the order table, its functions and triggers.
-- It REFUSES to run while finance_orders holds any row: those rows are members' order history and the link between an order
-- and its ledger trade. To stop the feature with orders present, redeploy the previous API instead (no order fills, and every
-- reservation releases by itself at its expiry, at most one day later) and leave this migration in place.
begin;
set local lock_timeout = '5s';
do $$
begin
  if to_regclass('public.finance_orders') is null then
    raise exception 'finance_orders does not exist';
  end if;
  lock table public.finance_orders in access exclusive mode;
  if exists (select 1 from public.finance_orders) then
    raise exception 'finance_orders is not empty: rollback refused (see the header of this file)';
  end if;
end;
$$;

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
    if v_amount > owned.cash then
      return jsonb_build_object('error', 'INSUFFICIENT_CASH');
    end if;
  else
    v_held := public.finance_challenge_held(target, v_market, v_exchange, v_symbol);
    if v_quantity > v_held then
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

drop trigger finance_orders_close_with_challenge on public.finance_challenges;
drop trigger finance_orders_close_with_account on public.finance_portfolio_accounts;
drop function public.finance_orders_close_with_challenge();
drop function public.finance_orders_close_with_account();
drop function public.finance_order_fill(uuid, jsonb);
drop function public.finance_order_due(integer);
drop function public.finance_order_cancel(uuid, uuid);
drop function public.finance_order_place(uuid, text, uuid, uuid, jsonb);
drop function public.finance_order_list(uuid, text, uuid);
drop function public.finance_order_json(public.finance_orders);
drop function public.finance_order_paper_held(uuid, text, text, text);
drop function public.finance_order_paper_cash(uuid);
drop function public.finance_order_reserved_shares(text, uuid, text, text, text);
drop function public.finance_order_reserved_cash(text, uuid);
drop table public.finance_orders;
drop function public.finance_orders_guard();
commit;
