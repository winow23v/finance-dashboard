#!/usr/bin/env python3
"""Native PG17 rehearsal of the simulated limit orders (migration 202612210001). Owns a new /tmp cluster; no remote connection.

Applies the portfolio, challenge, valuation and order migrations to a synthetic database and checks, as service_role:
reservations, fills, expiry, reset/abandon/end, idempotency, concurrent fill/cancel/place in two real sessions,
and the verify and rollback files. All data is synthetic.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import uuid

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
MIGRATIONS = ROOT / 'supabase/migrations'
FILES = ['202612160001_finance_portfolio.sql', '202612170001_finance_challenge.sql', '202612180001_finance_challenge_session_guard.sql',
         '202612190001_finance_journal.sql', '202612200001_finance_account_valuations.sql']
ORDERS = MIGRATIONS / '202612210001_finance_limit_orders.sql'
BIN = Path(shutil.which('initdb') or '/usr/lib/postgresql/17/bin/initdb').parent
FIXTURE = '''
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
grant usage on schema public to anon, authenticated, service_role;
create table public.finance_members (user_id uuid primary key, status text not null);
alter table public.finance_members enable row level security;
grant select on public.finance_members to service_role;
'''

trial = Path(tempfile.mkdtemp(prefix='finance-orders-', dir='/tmp'))
env = {'PATH': f'{BIN}:/usr/bin:/bin', 'PGHOST': str(trial), 'PGPORT': '55439', 'PGDATABASE': 'postgres', 'LC_ALL': 'C.UTF-8'}


def psql(sql, ok=True):
    run = subprocess.run([str(BIN / 'psql'), '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'], input=sql, text=True, capture_output=True, env=env)
    if ok and run.returncode:
        raise AssertionError(run.stderr[-2000:] + '\n--- SQL ---\n' + sql[-1500:])
    return run if not ok else run.stdout.strip()


def lit(value):
    return "'" + str(value).replace("'", "''") + "'"


def call(expr):
    out = psql(f'set role service_role; select {expr};')
    return json.loads(out) if out else None


def new_id():
    return str(uuid.uuid4())


def member():
    user = new_id()
    psql(f"insert into public.finance_members values ('{user}', 'approved');")
    return user


def paper(user, cash=1_000_000):
    account = call(f"public.finance_portfolio_read('{user}')")['paper']['id']
    if cash:
        topup(user, account, cash)
    return account


def topup(user, account, amount=1_000_000):
    answer = call(f"public.finance_portfolio_topup('{user}', '{account}', '{new_id()}', {amount})")
    assert 'error' not in answer, answer


def challenge(user, ends="now() + interval '7 days'"):
    answer = call(f"public.finance_challenge_join('{user}', '{new_id()}', 1, 'KR_US', 1000000, current_date, {ends})")
    assert 'error' not in answer, answer
    return answer['challenge']['id']


def spec(side='buy', quantity=10, price=10_000, market='KR', symbol='005930', rate=None, expires="interval '2 hours'", **extra):
    fx = f", 'fxRate', {rate}, 'fxDate', current_date, 'fxSource', 'synthetic'" if rate else ''
    body = (f"jsonb_build_object('market', '{market}', 'exchange', 'X', 'symbol', '{symbol}', 'side', '{side}', 'quantity', {quantity}, 'limitPrice', {price}, "
            f"'expiresAt', now() + {expires}, 'windowOpen', now() - interval '1 hour', 'windowClose', now() + interval '3 hours'{fx})")
    for patch in extra.values():
        body += f' || {patch}'
    return body


def place(user, kind, target, request=None, **kw):
    return call(f"public.finance_order_place('{user}', '{kind}', '{target}', '{request or new_id()}', {spec(**kw)})")


def placed(*args, **kw):
    answer = place(*args, **kw)
    assert answer.get('order', {}).get('status') == 'accepted', answer
    age(answer['order']['id'])
    return answer['order']['id']


def age(order):
    """Moves a synthetic order's acceptance 10 seconds back, past the clock tolerance, so it can be filled without waiting."""
    psql(f"""begin; alter table public.finance_orders disable trigger user;
      update public.finance_orders set placed_at = placed_at - interval '10 seconds' where id = '{order}';
      alter table public.finance_orders enable trigger user; commit;""")


def fill_expr(order, price, rate=None, observed='clock_timestamp()'):
    fx = f", 'fxRate', {rate}, 'fxDate', current_date, 'fxSource', 'synthetic'" if rate else ''
    return (f"public.finance_order_fill('{order}', jsonb_build_object('price', {price}, 'priceSource', 'synthetic', 'priceObservedAt', {observed}, "
            f"'windowOpen', now() - interval '1 hour', 'windowClose', now() + interval '3 hours', 'priceNotBefore', now() - interval '1 hour'{fx}))")


def fill(order, price, rate=None, observed='clock_timestamp()'):
    return call(fill_expr(order, price, rate, observed))


def status(order):
    return psql(f"select status from public.finance_orders where id = '{order}';")


def reserved(kind, target):
    return float(psql(f"select public.finance_order_reserved_cash('{kind}', '{target}');"))


def market_trade(user, account, side='buy', quantity=10, price=10_000, symbol='005930'):
    return call(f"""public.finance_portfolio_trade('{user}', '{account}', 'create', null, null, '{new_id()}', jsonb_build_object(
        'market', 'KR', 'exchange', 'X', 'symbol', '{symbol}', 'side', '{side}', 'date', (now() at time zone 'Asia/Seoul')::date,
        'quantity', {quantity}, 'price', {price}, 'currency', 'KRW'))""")


def challenge_trade(user, target, side='buy', quantity=10, price=10_000):
    return call(f"""public.finance_challenge_trade('{user}', '{target}', '{new_id()}', jsonb_build_object(
        'market', 'KR', 'exchange', 'X', 'symbol', '005930', 'side', '{side}', 'quantity', {quantity}, 'price', {price}, 'currency', 'KRW',
        'priceSource', 'synthetic', 'priceObservedAt', clock_timestamp(),
        'windowOpen', now() - interval '1 hour', 'windowClose', now() + interval '3 hours', 'priceNotBefore', now() - interval '1 hour'))""")


def race(first, second):
    """Runs `first` in a transaction that keeps its locks for a while, and `second` in another session meanwhile.
    Returns both answers; `second` must have waited for `first` to commit."""
    holder = subprocess.Popen([str(BIN / 'psql'), '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
    holder.stdin.write(f"set application_name = 'race-holder';\nset role service_role;\nbegin;\nselect {first};\nselect pg_sleep(2);\ncommit;\n")
    holder.stdin.close()
    for _ in range(100):
        if psql("select count(*) from pg_stat_activity where application_name = 'race-holder' and query like 'select pg_sleep%';") == '1':
            break
        time.sleep(0.05)
    else:
        raise AssertionError('first session never reached its pause: ' + holder.stderr.read()[-800:])
    started = time.monotonic()
    other = call(second)
    waited = time.monotonic() - started
    out = holder.stdout.read().strip().splitlines()
    assert holder.wait() == 0, holder.stderr.read()
    assert waited > 0.8, f'second session did not wait for the lock ({waited:.2f}s)'
    return json.loads(out[0]), other


passed = 0


def case(name):
    global passed
    passed += 1
    print(f'  ok {passed:02d} {name}', flush=True)


def main():
    subprocess.run([str(BIN / 'initdb'), '-D', str(trial / 'data'), '-A', 'trust', '-E', 'UTF8', '--no-sync'], check=True, capture_output=True, env=env)
    subprocess.run([str(BIN / 'pg_ctl'), '-D', str(trial / 'data'), '-w', '-l', str(trial / 'log'),
                    '-o', f"-k {trial} -p 55439 -c listen_addresses='' -c fsync=off", 'start'], check=True, capture_output=True, env=env)
    try:
        psql(FIXTURE)
        for name in FILES:
            psql((MIGRATIONS / name).read_text())
        before = psql("select string_agg(pg_get_functiondef(oid), '' order by proname) from pg_proc where proname in ('finance_portfolio_trade', 'finance_challenge_trade');")
        psql(ORDERS.read_text())
        rows = psql((HERE / 'orders/verify-202612210001.sql').read_text()).splitlines()
        assert len(rows) > 15 and all(row.endswith('|t') for row in rows[:-1]), rows
        case('migration applies and every verify check is true')

        # ---- reservation
        u = member(); a = paper(u)
        first = placed(u, 'paper', a, quantity=60)
        assert reserved('paper', a) == 600_000
        assert psql(f"select public.finance_order_paper_cash('{a}');") == '1000000'
        assert psql(f"select count(*) from public.finance_portfolio_transactions where account_id = '{a}';") == '0'
        case('a buy order reserves cash, moves none and writes no trade')

        answer = place(u, 'paper', a, quantity=50)
        assert answer['order']['status'] == 'rejected' and answer['order']['reason'] == 'INSUFFICIENT_CASH', answer
        assert reserved('paper', a) == 600_000
        case('a second buy beyond the free cash is rejected and reserves nothing')

        assert market_trade(u, a, quantity=50)['error'] == 'INSUFFICIENT_CASH'
        assert 'account' in market_trade(u, a, quantity=40)
        case('a market buy may spend free cash only')

        assert fill(first, 10_001)['error'] == 'PRICE_NOT_MET' and status(first) == 'accepted'
        case('a price above the buy limit does not fill')
        assert fill(first, 9_000, observed=f"(select placed_at from public.finance_orders where id = '{first}')")['error'] == 'STALE_QUOTE'
        assert fill(first, 9_000, observed="clock_timestamp() - interval '10 minutes'")['error'] == 'STALE_QUOTE'
        assert status(first) == 'accepted'
        case('a price from before the order, or an old one, does not fill')

        done = fill(first, 9_500)
        assert done['order']['status'] == 'filled' and done['order']['fillPrice'] == 9500, done
        assert reserved('paper', a) == 0
        assert psql(f"select public.finance_order_paper_cash('{a}');").startswith('30000')
        again = fill(first, 9_500)
        assert again['order']['tradeId'] == done['order']['tradeId']
        assert psql(f"select count(*) from public.finance_portfolio_transactions where account_id = '{a}';") == '2'
        case('a fill books the observed price once, releases the reservation and is idempotent')

        trade = done['order']['tradeId']
        rev = psql(f"select revision from public.finance_portfolio_accounts where id = '{a}';")
        assert call(f"public.finance_portfolio_trade('{u}', '{a}', 'delete', '{trade}', {rev}, null, null)")['error'] == 'ORDER_FILLED_TRADE'
        edit = lambda price, memo: call(f"""public.finance_portfolio_trade('{u}', '{a}', 'update', '{trade}', {rev}, null, jsonb_build_object(
            'market', 'KR', 'exchange', 'X', 'symbol', '005930', 'side', 'buy', 'date', (now() at time zone 'Asia/Seoul')::date,
            'quantity', 60, 'price', {price}, 'currency', 'KRW', 'memo', '{memo}'))""")
        assert edit(9400, 'x')['error'] == 'ORDER_FILLED_TRADE'
        assert 'account' in edit(9500, 'note')
        case('a filled order trade cannot be repriced or deleted, its memo can change')

        # ---- shares
        sell = placed(u, 'paper', a, side='sell', quantity=80, price=12_000)
        assert place(u, 'paper', a, side='sell', quantity=30, price=12_000)['order']['reason'] == 'OVERSELL'
        assert market_trade(u, a, side='sell', quantity=30)['error'] == 'OVERSELL'
        assert 'account' in market_trade(u, a, side='sell', quantity=20)
        case('a sell order reserves shares against other orders and market sells')
        assert fill(sell, 11_999)['error'] == 'PRICE_NOT_MET'
        assert fill(sell, 12_100)['order']['fillPrice'] == 12100
        assert psql(f"select public.finance_order_paper_held('{a}', 'KR', 'X', '005930');") == '0.00000000'
        case('a sell fills only at or above its limit, at the observed price')

        # ---- removing what a reservation stands on
        u = member(); a = paper(u, 100_000)
        assert 'account' in market_trade(u, a, quantity=10, price=10_000)
        assert 'account' in market_trade(u, a, side='sell', quantity=10, price=20_000)
        sale = psql(f"select id from public.finance_portfolio_transactions where account_id = '{a}' and side = 'sell';")
        hold = placed(u, 'paper', a, quantity=15)
        rev = psql(f"select revision from public.finance_portfolio_accounts where id = '{a}';")
        assert call(f"public.finance_portfolio_trade('{u}', '{a}', 'delete', '{sale}', {rev}, null, null)")['error'] == 'INSUFFICIENT_CASH'
        assert call(f"public.finance_order_cancel('{u}', '{hold}')")['order']['status'] == 'cancelled'
        assert reserved('paper', a) == 0
        assert 'account' in call(f"public.finance_portfolio_trade('{u}', '{a}', 'delete', '{sale}', {rev}, null, null)")
        case('deleting a sale that funds an open order is refused until the order is cancelled')

        u = member(); a = paper(u, 100_000)
        placed(u, 'paper', a, quantity=10)
        assert market_trade(u, a, quantity=0.00004)['error'] == 'INSUFFICIENT_CASH'
        assert reserved('paper', a) == 100_000
        case('not even a fraction of a won of reserved cash can be spent by a market trade')

        u = member(); a = paper(u)
        early = place(u, 'paper', a, quantity=10)['order']['id']
        assert fill(early, 9_000, observed="clock_timestamp() + interval '3 seconds'")['error'] == 'STALE_QUOTE'
        assert status(early) == 'accepted'
        case('a price stamped within the clock tolerance of acceptance does not fill')

        answer = place(u, 'paper', a, market='US', symbol='AAPL', quantity=1000000000, price=1000000000, rate=1400)
        assert answer['order']['status'] == 'rejected' and answer['order']['reason'] == 'INSUFFICIENT_CASH', answer
        case('the largest dollar order the validation allows is refused for cash, not by a numeric overflow')

        answer = call(f"""public.finance_portfolio_trade('{u}', '{a}', 'create', null, null, '{new_id()}', jsonb_build_object(
            'market', 'US', 'exchange', 'X', 'symbol', 'AAPL', 'side', 'buy', 'date', (now() at time zone 'Asia/Seoul')::date,
            'quantity', 1000000000, 'price', 0.0000001, 'currency', 'USD', 'fxRate', 1400, 'fxDate', current_date, 'fxSource', 'synthetic'))""")
        assert 'account' in answer, answer
        huge = placed(u, 'paper', a, side='sell', market='US', symbol='AAPL', quantity=1000000000, price=1, rate=1400)
        assert fill(huge, 1000000000, rate=1400)['error'] == 'INVALID_FILL' and status(huge) == 'accepted'
        assert fill(huge, 1000000, rate=1400)['order']['status'] == 'filled'
        case('a sell fill is refused only when its amount would not fit the ledger, without a database error')

        # ---- idempotency and validation
        u = member(); a = paper(u); request = new_id()
        one = place(u, 'paper', a, request=request, quantity=5)
        two = place(u, 'paper', a, request=request, quantity=5)
        assert one['order']['id'] == two['order']['id'] and reserved('paper', a) == 50_000
        assert place(u, 'paper', a, request=request, quantity=6)['error'] == 'REQUEST_REUSED'
        case('a repeated request returns the same order; the same id with other terms is refused')
        for kw in [dict(quantity=0), dict(quantity=1.5), dict(price=0), dict(price=100.5), dict(price='1.00001', market='US', rate=1400),
                   dict(market='US'), dict(symbol='bad symbol')]:
            assert place(u, 'paper', a, **kw)['error'] == 'INVALID_ORDER', kw
        assert place(u, 'paper', a, extra="jsonb_build_object('windowClose', now() - interval '1 second')")['error'] == 'MARKET_CLOSED'
        case('invalid quantity, price precision, missing rate and a closed window are refused')

        other = member(); paper(other)
        assert place(other, 'paper', a)['error'] == 'ACCOUNT_NOT_FOUND'
        assert call(f"public.finance_order_list('{other}', 'paper', '{a}')")['error'] == 'ACCOUNT_NOT_FOUND'
        assert call(f"public.finance_order_cancel('{other}', '{one['order']['id']}')")['error'] == 'ORDER_NOT_FOUND'
        real = call(f"public.finance_portfolio_read('{u}')")['real']['id']
        assert place(u, 'paper', real)['error'] == 'ACCOUNT_NOT_FOUND'
        case("another member's account and orders are unreachable; a real account takes no orders")

        for role in ['anon', 'authenticated']:
            assert psql(f'set role {role}; select count(*) from public.finance_orders;', ok=False).returncode != 0
            assert psql(f"set role {role}; select public.finance_order_due(1);", ok=False).returncode != 0
        assert psql('set role service_role; delete from public.finance_orders;', ok=False).returncode != 0
        assert psql(f"set role service_role; update public.finance_orders set limit_price = 1 where id = '{one['order']['id']}';", ok=False).returncode != 0
        assert psql(f"set role service_role; update public.finance_orders set status = 'open', closed_at = null where id = '{first}';", ok=False).returncode != 0
        case('clients have no access; terms and closed orders are immutable even for service_role')

        # ---- expiry
        short = placed(u, 'paper', a, quantity=5, expires="interval '700 milliseconds'")
        assert reserved('paper', a) == 100_000
        time.sleep(1)
        assert reserved('paper', a) == 50_000
        assert fill(short, 9_000)['error'] == 'ORDER_EXPIRED' and status(short) == 'expired'
        short = placed(u, 'paper', a, quantity=5, expires="interval '500 milliseconds'")
        time.sleep(0.8)
        listed = call(f"public.finance_order_list('{u}', 'paper', '{a}')")
        assert listed['reservedKrw'] == 50_000
        assert next(o for o in listed['orders'] if o['id'] == short)['status'] == 'expired'
        short = placed(u, 'paper', a, quantity=5, expires="interval '500 milliseconds'")
        time.sleep(0.8)
        due = call('public.finance_order_due(500)')
        assert short not in [o['id'] for o in due] and status(short) == 'expired'
        assert one['order']['id'] in [o['id'] for o in due] and status(one['order']['id']) == 'open'
        case('an order past its time holds nothing and cannot fill; list and due record it as expired')

        psql(f"update public.finance_members set status = 'suspended' where user_id = '{u}';")
        assert one['order']['id'] not in [o['id'] for o in call('public.finance_order_due(500)')]
        assert fill(one['order']['id'], 9_000)['error'] == 'MEMBER_NOT_APPROVED'
        psql(f"update public.finance_members set status = 'approved' where user_id = '{u}';")
        case('orders of a member who is no longer approved are neither handed out nor filled')

        # ---- reset
        rev = psql(f"select revision from public.finance_portfolio_accounts where id = '{a}';")
        assert 'account' in call(f"public.finance_portfolio_reset('{u}', '{a}', {rev})")
        assert status(one['order']['id']) == 'cancelled' and reserved('paper', a) == 0
        assert fill(one['order']['id'], 9_000)['error'] == 'ORDER_CLOSED'
        case('resetting the practice account cancels its open orders')

        # ---- dollar orders
        u = member(); a = paper(u)
        usd = placed(u, 'paper', a, market='US', symbol='AAPL', quantity=5, price=100, rate=1400)
        assert reserved('paper', a) == 700_000
        low = fill(usd, 100, rate=1300)
        assert low['order']['fillAmountKrw'] == 650_000 and low['order']['fillFxRate'] == 1300
        assert reserved('paper', a) == 0
        case('a dollar fill books the rate of the fill and releases the unused part of the reservation')
        u = member(); a = paper(u)
        usd = placed(u, 'paper', a, market='US', symbol='AAPL', quantity=5, price=100, rate=1400)
        placed(u, 'paper', a, quantity=30)
        assert fill(usd, 100, rate=1410)['error'] == 'FX_SHORTFALL'
        assert status(usd) == 'accepted'
        assert psql(f"select wait_reason from public.finance_orders where id = '{usd}';") == 'FX_SHORTFALL'
        assert psql(f"select count(*) from public.finance_portfolio_transactions where account_id = '{a}';") == '0'
        assert fill(usd, 99, rate=1410)['order']['status'] == 'filled'
        case('a rate rise beyond reservation plus free cash keeps the order open and never takes another order\'s cash')

        # ---- challenge
        u = member(); c = challenge(u)
        held = placed(u, 'challenge', c, quantity=60)
        assert challenge_trade(u, c, quantity=50)['error'] == 'INSUFFICIENT_CASH'
        assert 'challenge' in challenge_trade(u, c, quantity=40)
        s = placed(u, 'challenge', c, side='sell', quantity=30, price=12_000)
        assert challenge_trade(u, c, side='sell', quantity=20)['error'] == 'OVERSELL'
        assert 'challenge' in challenge_trade(u, c, side='sell', quantity=10)
        case('challenge market trades respect reserved cash and reserved shares')
        assert fill(held, 9_800)['order']['status'] == 'filled'
        assert fill(s, 12_500)['order']['status'] == 'filled'
        cash = float(psql(f"select cash from public.finance_challenges where id = '{c}';"))
        assert cash == 1_000_000 - 400_000 + 100_000 - 588_000 + 375_000, cash
        case('challenge fills move cash by the fill amount in both directions')

        waiting = placed(u, 'challenge', c, quantity=10)
        rev = psql(f"select revision from public.finance_challenges where id = '{c}';")
        assert 'challenge' in call(f"public.finance_challenge_abandon('{u}', '{c}', {rev})")
        assert status(waiting) == 'cancelled' and reserved('challenge', c) == 0
        assert fill(waiting, 9_000)['error'] == 'ORDER_CLOSED'
        case('abandoning a challenge cancels its open orders')

        u = member(); c = challenge(u, "now() + interval '63 seconds'")
        capped = placed(u, 'challenge', c, quantity=10)
        assert psql(f"select o.expires_at = c.ends_at from public.finance_orders o join public.finance_challenges c on c.id = o.challenge_id where o.id = '{capped}';") == 't'
        case('a challenge order cannot outlive the challenge')

        # End reached: the terms are frozen by trigger, so the clock is moved by disabling it for this synthetic row only.
        u = member(); c = challenge(u)
        ending = placed(u, 'challenge', c, quantity=10)
        psql(f"""begin; alter table public.finance_challenges disable trigger finance_challenges_settled_frozen;
          update public.finance_challenges set started_at = now() - interval '2 days', ends_at = now() - interval '1 second' where id = '{c}';
          alter table public.finance_challenges enable trigger finance_challenges_settled_frozen; commit;""")
        assert fill(ending, 9_000)['error'] == 'ORDER_CLOSED' and status(ending) == 'expired'
        assert psql(f"select count(*) from public.finance_challenge_trades where challenge_id = '{c}';") == '0'
        assert place(u, 'challenge', c)['error'] == 'CHALLENGE_ENDED'
        case('after the end instant nothing fills and nothing is accepted, even before the status has moved')

        u = member(); c = challenge(u)
        ending = placed(u, 'challenge', c, quantity=10)
        psql(f"""begin; alter table public.finance_challenges disable trigger finance_challenges_settled_frozen;
          update public.finance_challenges set started_at = now() - interval '2 days', ends_at = now() - interval '1 second' where id = '{c}';
          alter table public.finance_challenges enable trigger finance_challenges_settled_frozen; commit;""")
        call('public.finance_challenge_due()')
        assert status(ending) == 'expired'
        psql(f"""begin; alter table public.finance_challenges disable trigger finance_challenges_settled_frozen;
          update public.finance_challenges set ends_at = now() - interval '1 hour' where id = '{c}';
          alter table public.finance_challenges enable trigger finance_challenges_settled_frozen; commit;""")
        settled = call(f"public.finance_challenge_settle('{c}', '{{\"prices\":[]}}'::jsonb)")
        assert settled['challenge']['finalTotal'] == 1_000_000 and settled['challenge']['pnl'] == 0, settled
        case('the end sweep expires open orders and settlement counts the cash once, untouched by the reservation')

        # ---- daily valuation reads
        u = member(); a = paper(u)
        def target_of(account):
            after = 'null'
            while True:
                page = call(f'public.finance_valuation_targets({after}, 200)')
                for row in page:
                    if row['accountId'] == account:
                        return row
                if len(page) < 200:
                    return None
                after = lit(page[-1]['accountId'])
        plain = target_of(a)
        v = placed(u, 'paper', a, quantity=10)
        assert target_of(a) == plain
        call(f"public.finance_order_cancel('{u}', '{v}')")
        assert target_of(a) == plain
        case('placing and cancelling an order changes nothing the daily valuation reads')

        # ---- concurrency, two real sessions
        u = member(); a = paper(u)
        o = placed(u, 'paper', a, quantity=10)
        won, lost = race(f"public.finance_order_cancel('{u}', '{o}')", fill_expr(o, 9_000))
        assert won['order']['status'] == 'cancelled' and lost['error'] == 'ORDER_CLOSED', (won, lost)
        assert psql(f"select count(*) from public.finance_portfolio_transactions where account_id = '{a}';") == '0'
        case('cancel first, fill concurrently: only the cancellation takes effect')

        o = placed(u, 'paper', a, quantity=10)
        won, lost = race(fill_expr(o, 9_000), f"public.finance_order_cancel('{u}', '{o}')")
        assert won['order']['status'] == 'filled' and lost['error'] == 'ORDER_FILLED', (won, lost)
        assert psql(f"select count(*) from public.finance_portfolio_transactions where account_id = '{a}';") == '1'
        case('fill first, cancel concurrently: only the fill takes effect')

        o = placed(u, 'paper', a, quantity=10)
        won, other_answer = race(fill_expr(o, 9_000), fill_expr(o, 8_000))
        assert won['order']['fillPrice'] == 9000 and other_answer['order']['fillPrice'] == 9000, (won, other_answer)
        assert psql(f"select count(*) from public.finance_portfolio_transactions where account_id = '{a}';") == '2'
        case('two workers filling one order write one trade')

        u = member(); a = paper(u)
        won, lost = race(f"public.finance_order_place('{u}', 'paper', '{a}', '{new_id()}', {spec(quantity=60)})",
                         f"public.finance_order_place('{u}', 'paper', '{a}', '{new_id()}', {spec(quantity=60)})")
        assert won['order']['status'] == 'accepted' and lost['order']['reason'] == 'INSUFFICIENT_CASH', (won, lost)
        assert reserved('paper', a) == 600_000
        case('two devices placing at once cannot reserve the same cash')

        u = member(); a = paper(u)
        assert 'account' in market_trade(u, a, quantity=10)
        won, lost = race(f"public.finance_order_place('{u}', 'paper', '{a}', '{new_id()}', {spec(side='sell', quantity=10)})",
                         f"""public.finance_portfolio_trade('{u}', '{a}', 'create', null, null, '{new_id()}', jsonb_build_object(
                           'market', 'KR', 'exchange', 'X', 'symbol', '005930', 'side', 'sell', 'date', (now() at time zone 'Asia/Seoul')::date,
                           'quantity', 10, 'price', 10000, 'currency', 'KRW'))""")
        assert won['order']['status'] == 'accepted' and lost['error'] == 'OVERSELL', (won, lost)
        case('a sell order and a market sell at once cannot take the same shares')

        u = member(); c = challenge(u)
        o = placed(u, 'challenge', c, quantity=10)
        rev = psql(f"select revision from public.finance_challenges where id = '{c}';")
        won, lost = race(f"public.finance_challenge_abandon('{u}', '{c}', {rev})", fill_expr(o, 9_000))
        assert won['challenge']['status'] == 'abandoned' and lost['error'] == 'ORDER_CLOSED', (won, lost)
        assert psql(f"select count(*) from public.finance_challenge_trades where challenge_id = '{c}';") == '0'
        case('challenge closing while a fill waits for the lock: no trade is written')

        # ---- rollback
        rollback = (HERE / 'orders/rollback-202612210001.sql').read_text()
        refused = psql(rollback, ok=False)
        assert refused.returncode != 0 and 'not empty' in refused.stderr
        case('rollback refuses while orders exist')
        psql('truncate public.finance_orders;')
        psql(rollback)
        after = psql("select string_agg(pg_get_functiondef(oid), '' order by proname) from pg_proc where proname in ('finance_portfolio_trade', 'finance_challenge_trade');")
        assert after == before
        assert psql("select count(*) from pg_proc where proname like 'finance_order%';") == '0'
        case('rollback on an empty table restores the previous functions exactly')
    finally:
        subprocess.run([str(BIN / 'pg_ctl'), '-D', str(trial / 'data'), '-m', 'immediate', 'stop'], capture_output=True, env=env)
        shutil.rmtree(trial, ignore_errors=True)
    print(f'{passed} checks passed')


if __name__ == '__main__':
    main()
