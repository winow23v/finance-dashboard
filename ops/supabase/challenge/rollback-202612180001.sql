-- Rollback of 202612180001: restores the 202612170001 definitions of the two functions. No table or row is touched.
begin;
set local lock_timeout = '5s';
create or replace function public.finance_challenge_positions(target uuid)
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

revoke all on function public.finance_challenge_positions(uuid) from public, anon, authenticated, service_role;
revoke all on function public.finance_challenge_trade(uuid, uuid, uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.finance_challenge_positions(uuid) to service_role;
grant execute on function public.finance_challenge_trade(uuid, uuid, uuid, jsonb) to service_role;
commit;
