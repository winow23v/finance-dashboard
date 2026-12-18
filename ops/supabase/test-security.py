#!/usr/bin/env python3
"""Native PG17 security rehearsal. Owns a new /tmp cluster; no remote connection.

Default: synthetic CI fixture. --source-data: COPY a stopped, previously verified
restore cluster (private local evidence); never start or modify the source.
All SQL, including failure diagnostics, stays in the private trial directory.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
MIGRATIONS = ROOT / 'supabase/migrations'
SEC = MIGRATIONS / '202612020001_finance_security_boundary.sql'
PHASE18 = MIGRATIONS / '202611300001_finance_filing_only.sql'
DENY = MIGRATIONS / '202612090001_finance_explicit_client_deny.sql'
DENY_TABLES = ['finance_annual_accounts', 'finance_annual_filing_observations', 'finance_annual_filings', 'finance_fundamental_snapshots', 'finance_instruments',
               'finance_issuers', 'finance_member_watchlist', 'finance_members']
# Reviewed and applied in production (SEC-HOTFIX-02, 36fb617). Any edit to it must fail here, not be re-applied.
DENY_SHA256 = '61c99a2104c29780a43e5770d90a1b505c2e1d4972835ac630a670f8413d1289'
# Prepared, not applied. Every migration ordered after DENY must be listed here and rehearsed at the end of main().
WORKSPACE = MIGRATIONS / '202612100001_finance_member_workspace.sql'
WORKSPACE_TABLE = 'finance_member_workspace'
WORKSPACE_FUNCTIONS = ['finance_read_workspace(uuid)', 'finance_write_workspace(uuid,integer,jsonb)', 'finance_read_watchlist_dates(uuid)']
CONSENT = MIGRATIONS / '202612150001_finance_member_analytics_consent.sql'
CONSENT_TABLES = ['finance_member_analytics_consent', 'finance_member_analytics_consent_history']
CONSENT_FUNCTIONS = ['finance_read_analytics_consent(uuid)', 'finance_write_analytics_consent(uuid,boolean,text,integer)']
PORTFOLIO = MIGRATIONS / '202612160001_finance_portfolio.sql'
PORTFOLIO_TABLES = ['finance_portfolio_accounts', 'finance_portfolio_transactions', 'finance_portfolio_cash_ledger']
PORTFOLIO_GRANTS = dict(finance_portfolio_accounts="array['INSERT','SELECT','UPDATE']",
                        finance_portfolio_transactions="array['INSERT','SELECT','UPDATE']",
                        finance_portfolio_cash_ledger="array['INSERT','SELECT']")
CHALLENGE_TABLES = ['finance_challenges', 'finance_challenge_trades']
CHALLENGE_GRANTS = dict(finance_challenges="array['INSERT','SELECT','UPDATE']", finance_challenge_trades="array['INSERT','SELECT']")
CHALLENGE_FUNCTIONS = ['finance_challenge_trades_frozen()', 'finance_challenges_settled_frozen()', 'finance_challenge_held(uuid,text,text,text)',
                       'finance_challenge_positions(uuid)', 'finance_challenge_state(uuid,boolean)', 'finance_challenge_due(interval)',
                       'finance_challenge_read(uuid)', 'finance_challenge_detail(uuid,uuid)',
                       'finance_challenge_join(uuid,uuid,integer,text,numeric,date,timestamptz)', 'finance_challenge_trade(uuid,uuid,uuid,jsonb)',
                       'finance_challenge_abandon(uuid,uuid,integer)', 'finance_challenge_settle(uuid,jsonb)']
PORTFOLIO_FUNCTIONS = ['finance_portfolio_state(uuid)', 'finance_portfolio_read(uuid)', 'finance_portfolio_held(uuid,text,text,text)', 'finance_portfolio_newly_short(jsonb,jsonb)',
                       'finance_portfolio_cash_shortfall(uuid)', 'finance_portfolio_trade(uuid,uuid,text,uuid,integer,uuid,jsonb)',
                       'finance_portfolio_topup(uuid,uuid,uuid,numeric)', 'finance_portfolio_reset(uuid,uuid,integer)']
CHALLENGE = MIGRATIONS / '202612170001_finance_challenge.sql'
CHALLENGE_GUARD = MIGRATIONS / '202612180001_finance_challenge_session_guard.sql'
JOURNAL = MIGRATIONS / '202612190001_finance_journal.sql'
JOURNAL_TABLES = ['finance_journal_entries']
JOURNAL_GRANTS = dict(finance_journal_entries="array['INSERT','SELECT','UPDATE']")
JOURNAL_FUNCTIONS = ['finance_journal_json(uuid)', 'finance_journal_save(uuid,text,uuid,integer,uuid,jsonb)', 'finance_journal_delete(uuid,uuid,integer)',
                      'finance_journal_list(uuid,jsonb)']
VALUATION = MIGRATIONS / '202612200001_finance_account_valuations.sql'
VALUATION_TABLE = 'finance_account_valuations'
VALUATION_FUNCTIONS = ['finance_valuation_targets(uuid,integer)', 'finance_valuation_save(uuid,text,uuid,integer,jsonb)', 'finance_valuation_read(uuid,text,uuid)']
ORDERS = MIGRATIONS / '202612210001_finance_limit_orders.sql'
AUTO = MIGRATIONS / '202612220001_finance_auto_trading.sql'
AUTO_TABLES = ['finance_auto_accounts', 'finance_auto_positions', 'finance_auto_orders', 'finance_auto_valuations']
AFTER_DENY = [WORKSPACE, CONSENT, PORTFOLIO, CHALLENGE, CHALLENGE_GUARD, JOURNAL, VALUATION, ORDERS, AUTO]


def migration_order():
    """Versions unique and well formed; security migrations in their required order; DENY pinned; nothing unreviewed after it."""
    names = sorted(p.name for p in MIGRATIONS.glob('*.sql'))
    versions = [n.split('_')[0] for n in names]
    assert all(re.fullmatch(r'\d{12}_[a-z0-9_]+\.sql', n) for n in names), names
    assert len(set(versions)) == len(versions), 'duplicate migration version'
    assert all(p.name in names for p in (PHASE18, SEC, DENY, *AFTER_DENY))
    order = [p.name.split('_')[0] for p in (PHASE18, SEC, DENY, *AFTER_DENY)]
    assert order == sorted(order) and len(set(order)) == len(order)
    assert hashlib.sha256(DENY.read_bytes()).hexdigest() == DENY_SHA256, 'DENY migration changed'
    assert [n for n in names if n > DENY.name] == [p.name for p in AFTER_DENY], 'unreviewed migration after DENY'


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def check(expr, label):
    return "do $$ begin if not coalesce((" + expr + "),false) then raise exception " + literal(label) + "; end if; end $$;\n"


def financial_payload():
    report = dict(corp_code='99900001', business_year=2025, report_code='11011', scope='CFS',
                  receipt_id='20260328000001', source_hash='a' * 64, source_version=1,
                  collected_at='2026-11-26T00:00:00Z', fiscal_end='2025-12-31', filed_at='2026-03-28',
                  provenance={}, accounts=[dict(account_key='netIncome', current_amount='100',
                                                previous_amount='90', currency='KRW', unit='currency-unit', evidence={})])
    ref = dict(year=2025, scope='CFS', receiptId=report['receipt_id'], sourceHash=report['source_hash'])
    metrics = {key: dict(formulaVersion='sec-fixture', searchValue=value, reportRef=ref,
                        receipt=dict(id=report['receipt_id'])) for key, value in [('per', '10'), ('pbr', '2'), ('roe', '20')]}
    payload = dict(mode='observed', instrument=dict(market='KOSPI', symbol='999991', isin='KR7999991001',
                   share_class='common', as_of='2026-11-26', corp_code='99900001'), reports=[report],
                   snapshot=dict(snapshot_id='b' * 64, corp_code='99900001', issuer_name='SEC synthetic fixture',
                   market='KOSPI', symbol='999991', issue_as_of='2026-11-26', evaluation_date='2026-11-26',
                   source_observed_at='2026-11-26T00:00:00Z', calculated_at='2026-11-26T05:00:00Z',
                   formula_version='sec-fixture', coverage='partial-coverage', sector='non-financial',
                   issuer_market_cap='1000', metrics=metrics))
    return payload


def runtime_sql():
    # All data is synthetic, even when testing a private copy of a real restore.
    uid = '99999999-0000-4000-8000-000000000001'
    payload = financial_payload()
    sql = 'begin; set local role postgres;\n'
    sql += check("not (select rolsuper from pg_roles where rolname=current_user)", 'migration/runtime owner must not be superuser')
    sql += f"insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,is_anonymous) values ('{uid}','sec@example.test',now(),'{{\"provider\":\"google\"}}',false);\n"
    sql += "set local role service_role;\n"
    sql += f"insert into public.finance_members(user_id,email,status) values ('{uid}','sec@example.test','pending');\n"
    sql += f"update public.finance_members set status='approved',reviewed_by='{uid}',reviewed_at=now() where user_id='{uid}';\n"
    sql += check(f"(select status='approved' from public.finance_members where user_id='{uid}')", 'service admin approval')
    sql += f"insert into public.finance_member_watchlist(user_id,market,exchange,symbol) values ('{uid}','KR','XKRX','999991');\n"
    sql += check(f"jsonb_array_length(public.finance_read_watchlist('{uid}'))=1", 'service watchlist save/read')
    sql += check("public.finance_stage_fundamentals(" + literal(json.dumps(payload)) + "::jsonb)->>'status'='staged'", 'legacy collection RPC')
    sql += check("public.finance_review_fundamentals('" + 'b' * 64 + "','publish',null)='published'", 'legacy publication RPC')
    sql += check("(select per=10 and pbr=2 and roe=20 from public.finance_fundamental_snapshots where snapshot_id='" + 'b' * 64 + "')", 'PER PBR ROE source access')
    sql += 'reset role; set local role postgres;\n'
    sql += check("(select metrics #>> '{per,searchValue}'='10' from public.finance_published_fundamentals where snapshot_id='" + 'b' * 64 + "')", 'owner internal financial projection')
    # Every client identity must be denied the retired view, even approved users.
    # Their normal API path remains covered by membership.test.mjs.
    for status in ['pending', 'approved', 'rejected', 'suspended']:
        sql += f"update public.finance_members set status='{status}' where user_id='{uid}';\n"
        sql += 'set local role authenticated;\n'
        claims = json.dumps(dict(sub=uid, role='authenticated', app_metadata=dict(provider='google')))
        sql += "select set_config('request.jwt.claims'," + literal(claims) + ',true);\n'
        for stmt in ['select * from public.finance_published_fundamentals', 'select * from public.finance_members',
                     'select * from public.finance_member_watchlist', 'select * from auth.users',
                     'select * from public.finance_fundamental_snapshots']:
            sql += denied(stmt)
        sql += 'reset role; set local role postgres;\n'
    for role in ['anon', 'authenticated', 'service_role']:
        sql += 'set local role ' + role + ';\n'
        sql += check('not (select rolsuper from pg_roles where rolname=current_user)', 'non-superuser runtime')
        sql += denied('select * from public.finance_published_fundamentals')
        sql += denied('select * from auth.users')
        sql += denied('select public.rls_auto_enable()')
        if role != 'service_role':
            sql += denied("select public.finance_stage_fundamentals('{}'::jsonb)")
            sql += denied(f"select public.finance_read_watchlist('{uid}')")
            sql += denied("insert into public.finance_member_watchlist(user_id,market,exchange,symbol) values ('" + uid + "','KR','XKRX','999992')")
        sql += 'reset role;\n'
    sql += 'set local role postgres;\n'
    for stmt, name in [('create table public.sec_auto_rls(id int)', 'sec_auto_rls'),
                       ('create table public.sec_auto_rls_as as select 1 id', 'sec_auto_rls_as'),
                       ('select 1 id into public.sec_auto_rls_into', 'sec_auto_rls_into')]:
        sql += stmt + ';\n'
        sql += check("(select relrowsecurity from pg_class where oid='public." + name + "'::regclass)", 'event trigger ' + name)
    sql += 'rollback;\n'
    return sql


def denied(stmt):
    return "do $denied$ begin begin execute " + literal(stmt) + "; raise exception 'unexpected access'; exception when insufficient_privilege then null; end; end $denied$;\n"


def deny_policy_sql(tables=DENY_TABLES):
    # Even if a later mistake grants table access and adds a permissive policy, the restrictive policy still denies.
    sql = 'begin;\n'
    for t in tables:
        sql += f'grant select,insert,update,delete on public.{t} to anon,authenticated; create policy sec_mistake on public.{t} using (true) with check (true);\n'
    for role in ['anon', 'authenticated']:
        sql += f'set local role {role};\n'
        for t in tables:
            sql += check(f'(select count(*)=0 from public.{t})', role + ' reads nothing from ' + t)
            sql += denied(f'insert into public.{t} default values')
        sql += 'reset role;\n'
    return sql + 'rollback;\n'


def deny_result_sql(tables=DENY_TABLES, label='exactly the eight expected deny policies'):
    names = ','.join(literal(t) for t in tables)
    return check("(select count(*)=" + str(len(tables)) + " and bool_and(c.relname in (" + names + ") and c.relrowsecurity and p.polname='deny_direct_client_access'"
                 " and not p.polpermissive and p.polcmd='*' and pg_get_expr(p.polqual,p.polrelid)='false' and pg_get_expr(p.polwithcheck,p.polrelid)='false'"
                 " and (select array_agg(r.rolname::text order by r.rolname) from pg_roles r where r.oid=any(p.polroles))=array['anon','authenticated'])"
                 " from pg_policy p join pg_class c on c.oid=p.polrelid where c.relnamespace='public'::regnamespace and c.relname like 'finance_%')",
                 label)


def workspace_catalog_sql():
    # Migration 202612100001: RLS on, same restrictive deny shape, service_role select/insert/update only, functions
    # invoker-rights with an empty search_path and executable by service_role alone.
    t = 'public.' + WORKSPACE_TABLE
    sql = check(f"(select relrowsecurity from pg_class where oid='{t}'::regclass)", 'workspace RLS on')
    for role in ['public', 'anon', 'authenticated']:
        sql += check(f"not exists (select 1 from aclexplode((select relacl from pg_class where oid='{t}'::regclass)) a where a.grantee="
                     + ("0" if role == 'public' else f"'{role}'::regrole") + ")", 'no workspace table grant to ' + role)
    sql += check(f"(select array_agg(a.privilege_type::text order by a.privilege_type) from aclexplode((select relacl from pg_class where oid='{t}'::regclass)) a"
                 " where a.grantee='service_role'::regrole)=array['INSERT','SELECT','UPDATE']", 'service_role select/insert/update only')
    sql += check(f"not exists (select 1 from pg_attribute where attrelid='{t}'::regclass and attacl is not null)", 'no column grants on workspace')
    for fn in WORKSPACE_FUNCTIONS:
        f = f"'public.{fn}'::regprocedure"
        sql += check(f"(select not prosecdef and proconfig=array['search_path=\"\"'] from pg_proc where oid={f})", fn + ' invoker, empty search_path')
        sql += check(f"(select array_agg(distinct a.grantee::regrole::text) from aclexplode((select proacl from pg_proc where oid={f})) a"
                     " where a.grantee<>(select proowner from pg_proc where oid=" + f + "))=array['service_role']", fn + ' executable by service_role only')
    return sql


def workspace_runtime_sql():
    # Invoker-rights functions over an RLS table: prove service_role really reaches rows, and clients reach nothing.
    uid = '99999999-0000-4000-8000-000000000002'
    doc = literal(json.dumps(dict(version=1, groups=[], notes={}, addedAt={}, updatedAt=None)))
    sql = 'begin; set local role postgres;\n'
    sql += f"insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,is_anonymous) values ('{uid}','ws@example.test',now(),'{{\"provider\":\"google\"}}',false);\n"
    sql += 'set local role service_role;\n'
    sql += f"insert into public.finance_members(user_id,email,status) values ('{uid}','ws@example.test','approved');\n"
    sql += f"insert into public.finance_member_watchlist(user_id,market,exchange,symbol) values ('{uid}','KR','XKRX','999991');\n"
    w = f"public.finance_write_workspace('{uid}',%d,{doc}::jsonb)"
    sql += check((w % 0) + '=1', 'workspace first write')
    sql += check((w % 0) + ' is null', 'second create refused')
    sql += check((w % 1) + '=2', 'workspace write at current revision')
    sql += check((w % 1) + ' is null', 'stale revision refused')
    sql += check(f"(public.finance_read_workspace('{uid}')->>'revision')='2' and public.finance_read_workspace('{uid}')->'document'={doc}::jsonb", 'workspace read')
    sql += check(f"jsonb_array_length(public.finance_read_watchlist_dates('{uid}'))=1", 'watchlist dates read')
    sql += f"do $c$ begin begin perform public.finance_write_workspace('{uid}',2,'{{\"version\":\"2\",\"groups\":[]}}'::jsonb); raise exception 'bad document accepted'; exception when check_violation then null; end; end $c$;\n"
    sql += denied(f"delete from public.{WORKSPACE_TABLE}")
    sql += 'reset role; set local role postgres;\n'
    claims = literal(json.dumps(dict(sub=uid, role='authenticated', app_metadata=dict(provider='google'))))
    for role in ['anon', 'authenticated']:
        sql += f'set local role {role};\n'
        sql += "select set_config('request.jwt.claims'," + claims + ',true);\n'
        sql += denied(f'select * from public.{WORKSPACE_TABLE}')
        sql += denied(f"insert into public.{WORKSPACE_TABLE}(user_id,document) values ('{uid}',{doc}::jsonb)")
        sql += denied(f"update public.{WORKSPACE_TABLE} set revision=revision")
        sql += denied(f"select public.finance_read_workspace('{uid}')")
        sql += denied('select ' + (w % 2))
        sql += denied(f"select public.finance_read_watchlist_dates('{uid}')")
        sql += 'reset role; set local role postgres;\n'
    sql += check(f"(select revision=2 from public.{WORKSPACE_TABLE} where user_id='{uid}')", 'client attempts changed nothing')
    return sql + 'rollback;\n'


def consent_catalog_sql():
    # Migration 202612150001: RLS on, restrictive deny, least privilege for service_role, invoker functions only.
    sql = ''
    for table, grants in zip(CONSENT_TABLES, [['INSERT', 'SELECT', 'UPDATE'], ['INSERT', 'SELECT']]):
        t = 'public.' + table
        acl = f"aclexplode((select relacl from pg_class where oid='{t}'::regclass)) a"
        sql += check(f"(select relrowsecurity from pg_class where oid='{t}'::regclass)", table + ' RLS on')
        for role in ['public', 'anon', 'authenticated']:
            sql += check(f"not exists (select 1 from {acl} where a.grantee=" + ("0" if role == 'public' else f"'{role}'::regrole") + ")",
                         'no grant on ' + table + ' to ' + role)
        sql += check(f"(select array_agg(a.privilege_type::text order by a.privilege_type) from {acl} where a.grantee='service_role'::regrole)="
                     "array[" + ','.join(f"'{g}'" for g in grants) + "]", table + ' service_role privileges')
        sql += check(f"not exists (select 1 from pg_attribute where attrelid='{t}'::regclass and attacl is not null)", 'no column grants on ' + table)
    for fn in CONSENT_FUNCTIONS:
        f = f"'public.{fn}'::regprocedure"
        sql += check(f"(select not prosecdef and proconfig=array['search_path=\"\"'] from pg_proc where oid={f})", fn + ' invoker, empty search_path')
        sql += check(f"(select array_agg(distinct a.grantee::regrole::text) from aclexplode((select proacl from pg_proc where oid={f})) a"
                     " where a.grantee<>(select proowner from pg_proc where oid=" + f + "))=array['service_role']", fn + ' executable by service_role only')
    return sql


def consent_runtime_sql():
    # service_role stores one current choice per member with its history; clients reach nothing.
    uid = '99999999-0000-4000-8000-000000000003'
    table, history = CONSENT_TABLES
    sql = 'begin; set local role postgres;\n'
    sql += f"insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,is_anonymous) values ('{uid}','consent@example.test',now(),'{{\"provider\":\"google\"}}',false);\n"
    sql += 'set local role service_role;\n'
    sql += f"insert into public.finance_members(user_id,email,status) values ('{uid}','consent@example.test','approved');\n"
    write = f"public.finance_write_analytics_consent('{uid}',%s,'2026-12-15',%d)"
    rows = f"(select count(*) from public.{history} where user_id='{uid}')"
    sql += check(f"public.finance_read_analytics_consent('{uid}') is null", 'unanswered reads null')
    sql += check('(' + write % ('true', 0) + "->>'granted')='true'", 'agreement stored')
    sql += check(write % ('true', 0) + ' is null', 'second first answer refused')
    sql += check('(' + write % ('true', 1) + "->>'revision')='2'", 'repeat accepted at current revision')
    sql += check(rows + '=1', 'repeat adds no history')
    sql += check('(' + write % ('false', 0) + "->>'granted')='false'", 'withdrawal needs no revision')
    sql += check(write % ('true', 2) + ' is null', 'late agreement refused after withdrawal')
    sql += check(f"(public.finance_read_analytics_consent('{uid}')->>'granted')='false'", 'withdrawal stands')
    sql += check(rows + '=2', 'change recorded')
    sql += f"do $c$ begin begin perform public.finance_write_analytics_consent('{uid}',false,'v1',0); raise exception 'bad version accepted'; exception when check_violation then null; end; end $c$;\n"
    sql += denied(f'delete from public.{table}')
    sql += denied(f'update public.{history} set analytics_consent=true')
    sql += denied(f'delete from public.{history}')
    sql += 'reset role; set local role postgres;\n'
    claims = literal(json.dumps(dict(sub=uid, role='authenticated', app_metadata=dict(provider='google'))))
    for role in ['anon', 'authenticated']:
        sql += f'set local role {role};\n'
        sql += "select set_config('request.jwt.claims'," + claims + ',true);\n'
        sql += denied(f'select * from public.{table}')
        sql += denied(f'select * from public.{history}')
        sql += denied(f'update public.{table} set analytics_consent=true')
        sql += denied(f"select public.finance_read_analytics_consent('{uid}')")
        sql += denied('select ' + write % ('true', 3))
        sql += 'reset role; set local role postgres;\n'
    sql += check(f"(select not analytics_consent from public.{table} where user_id='{uid}')", 'client attempts changed nothing')
    return sql + 'rollback;\n'


def portfolio_catalog_sql():
    # Migration 202612160001: RLS on, restrictive deny, least privilege for service_role (never delete), invoker functions only.
    sql = ''
    for name in PORTFOLIO_TABLES:
        t = 'public.' + name
        sql += check(f"(select relrowsecurity from pg_class where oid='{t}'::regclass)", name + ' RLS on')
        for role in ['public', 'anon', 'authenticated']:
            sql += check(f"not exists (select 1 from aclexplode((select relacl from pg_class where oid='{t}'::regclass)) a where a.grantee="
                         + ("0" if role == 'public' else f"'{role}'::regrole") + ")", 'no portfolio table grant to ' + role)
        sql += check(f"(select array_agg(a.privilege_type::text order by a.privilege_type) from aclexplode((select relacl from pg_class where oid='{t}'::regclass)) a"
                     f" where a.grantee='service_role'::regrole)={PORTFOLIO_GRANTS[name]}", name + ' service_role least privilege')
        sql += check(f"not exists (select 1 from pg_attribute where attrelid='{t}'::regclass and attacl is not null)", 'no column grants on ' + name)
    for seq in ['finance_portfolio_transactions_seq_seq', 'finance_portfolio_cash_ledger_seq_seq']:
        for role in ['anon', 'authenticated']:
            sql += check(f"not has_sequence_privilege('{role}','public.{seq}','USAGE,SELECT,UPDATE')", seq + ' closed to ' + role)
    for fn in PORTFOLIO_FUNCTIONS:
        f = f"'public.{fn}'::regprocedure"
        sql += check(f"(select not prosecdef and proconfig=array['search_path=\"\"'] from pg_proc where oid={f})", fn + ' invoker, empty search_path')
        sql += check(f"(select array_agg(distinct a.grantee::regrole::text) from aclexplode((select proacl from pg_proc where oid={f})) a"
                     " where a.grantee<>(select proowner from pg_proc where oid=" + f + "))=array['service_role']", fn + ' executable by service_role only')
    return sql


PORTFOLIO_MEMBER = '99999999-0000-4000-8000-000000000004'
PORTFOLIO_OTHER = '99999999-0000-4000-8000-000000000005'


def portfolio_members_sql():
    sql = ''
    for uid, mail in [(PORTFOLIO_MEMBER, 'pf@example.test'), (PORTFOLIO_OTHER, 'pf2@example.test')]:
        sql += f"insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,is_anonymous) values ('{uid}','{mail}',now(),'{{\"provider\":\"google\"}}',false);\n"
        sql += f"insert into public.finance_members(user_id,email,status) values ('{uid}','{mail}','approved');\n"
    return sql


def portfolio_account(kind, uid=PORTFOLIO_MEMBER):
    return f"(select id from public.finance_portfolio_accounts where user_id='{uid}' and kind='{kind}' and status='active')"


def portfolio_trade(request, side='buy', quantity=1, price=60000, account=None, uid=PORTFOLIO_MEMBER):
    trade = literal(json.dumps(dict(market='KR', exchange='XKRX', symbol='005930', side=side, quantity=quantity, price=price, currency='KRW')))
    body = f"jsonb_set({trade}::jsonb,'{{date}}',to_jsonb(((now() at time zone 'Asia/Seoul')::date)::text))"
    return (f"public.finance_portfolio_trade('{uid}',{account or portfolio_account('paper')},'create',null,null,"
            f"'{request}',{body})")


def portfolio_topup(request, amount=100000, account=None, uid=PORTFOLIO_MEMBER):
    return f"public.finance_portfolio_topup('{uid}',{account or portfolio_account('paper')},'{request}',{amount})"


def portfolio_runtime_sql():
    # service_role reaches rows through the functions, another member's account stays closed, clients reach nothing.
    sql = 'begin; set local role postgres;\n' + portfolio_members_sql() + 'set local role service_role;\n'
    sql += check(f"public.finance_portfolio_read('{PORTFOLIO_MEMBER}') ? 'paper' and public.finance_portfolio_read('{PORTFOLIO_OTHER}') ? 'real'", 'accounts opened')
    r = lambda n: f'99999999-0000-4000-9000-0000000000{n:02d}'
    sql += check(portfolio_trade(r(1)) + "->>'error'='INSUFFICIENT_CASH'", 'no money yet')
    sql += check(portfolio_topup(r(2)) + " ? 'account'", 'top-up')
    sql += check(portfolio_trade(r(3)) + " ? 'account'", 'buy')
    sql += check(portfolio_trade(r(4), side='sell', quantity=2) + "->>'error'='OVERSELL'", 'oversell refused')
    mine = portfolio_account('paper')
    sql += check(portfolio_topup(r(5), account=mine, uid=PORTFOLIO_OTHER) + "->>'error'='ACCOUNT_NOT_FOUND'", 'foreign top-up refused')
    sql += check(portfolio_trade(r(6), account=mine, uid=PORTFOLIO_OTHER) + "->>'error'='ACCOUNT_NOT_FOUND'", 'foreign trade refused')
    sql += check(f"public.finance_portfolio_reset('{PORTFOLIO_OTHER}',{mine},3)->>'error'='ACCOUNT_NOT_FOUND'", 'foreign reset refused')
    sql += check(f"public.finance_portfolio_reset('{PORTFOLIO_MEMBER}',{mine},3) ? 'account'", 'reset')
    sql += denied('delete from public.finance_portfolio_transactions')
    sql += denied('delete from public.finance_portfolio_cash_ledger')
    sql += denied('update public.finance_portfolio_cash_ledger set amount=amount')
    sql += 'reset role; set local role postgres;\n'
    claims = literal(json.dumps(dict(sub=PORTFOLIO_MEMBER, role='authenticated', app_metadata=dict(provider='google'))))
    for role in ['anon', 'authenticated']:
        sql += f'set local role {role};\n'
        sql += "select set_config('request.jwt.claims'," + claims + ',true);\n'
        for name in PORTFOLIO_TABLES:
            sql += denied(f'select * from public.{name}')
            sql += denied(f'delete from public.{name}')
        sql += denied(f"select public.finance_portfolio_read('{PORTFOLIO_MEMBER}')")
        sql += denied('select ' + portfolio_topup(r(7), account=f"'{r(8)}'"))
        sql += denied(f"select public.finance_portfolio_reset('{PORTFOLIO_MEMBER}','{r(8)}',1)")
        sql += 'reset role; set local role postgres;\n'
    return sql + 'rollback;\n'


def portfolio_concurrency(sql, start):
    """Two real sessions: the second write waits for the first, then sees it. Committed rows are removed afterwards."""
    service = 'set role service_role;\n'
    sql('set role postgres;\n' + portfolio_members_sql())
    sql(service + f"select public.finance_portfolio_read('{PORTFOLIO_MEMBER}');\nselect " + portfolio_topup('99999999-0000-4000-9000-000000000010') + ';')

    def race(first, second):
        holder = start('begin;\n' + service + 'select ' + first + ';\nselect pg_sleep(2);\ncommit;\n')
        time.sleep(0.5)
        began = time.monotonic()
        waited = sql(service + 'select ' + second + ';')
        assert holder.wait(timeout=30) == 0
        assert time.monotonic() - began > 0.8, 'the second write did not wait for the account lock'
        return waited

    r = lambda n: f'99999999-0000-4000-9000-0000000000{n:02d}'
    assert 'INSUFFICIENT_CASH' in race(portfolio_trade(r(11)), portfolio_trade(r(12))), 'cash spent twice'
    assert 'OVERSELL' in race(portfolio_trade(r(13), side='sell'), portfolio_trade(r(14), side='sell')), 'shares sold twice'
    race(portfolio_topup(r(15)), portfolio_topup(r(15)))
    assert sql(f"select count(*)||','||sum(amount) from public.finance_portfolio_cash_ledger;").strip() == '2,200000', 'repeated top-up recorded twice'
    sql(f"delete from public.finance_members where user_id in ('{PORTFOLIO_MEMBER}','{PORTFOLIO_OTHER}');\n"
        f"delete from auth.users where id in ('{PORTFOLIO_MEMBER}','{PORTFOLIO_OTHER}');")


def challenge_catalog_sql():
    # Migration 202612170001: RLS on, restrictive deny, least privilege (trades are insert-only), invoker functions only.
    sql = ''
    for name in CHALLENGE_TABLES:
        t = 'public.' + name
        sql += check(f"(select relrowsecurity from pg_class where oid='{t}'::regclass)", name + ' RLS on')
        for role in ['public', 'anon', 'authenticated']:
            sql += check(f"not exists (select 1 from aclexplode((select relacl from pg_class where oid='{t}'::regclass)) a where a.grantee="
                         + ("0" if role == 'public' else f"'{role}'::regrole") + ")", 'no challenge table grant to ' + role)
        sql += check(f"(select array_agg(a.privilege_type::text order by a.privilege_type) from aclexplode((select relacl from pg_class where oid='{t}'::regclass)) a"
                     f" where a.grantee='service_role'::regrole)={CHALLENGE_GRANTS[name]}", name + ' service_role least privilege')
        sql += check(f"not exists (select 1 from pg_attribute where attrelid='{t}'::regclass and attacl is not null)", 'no column grants on ' + name)
    for role in ['anon', 'authenticated']:
        sql += check(f"not has_sequence_privilege('{role}','public.finance_challenge_trades_seq_seq','USAGE,SELECT,UPDATE')", 'challenge sequence closed to ' + role)
    for fn in CHALLENGE_FUNCTIONS:
        f = f"'public.{fn}'::regprocedure"
        sql += check(f"(select not prosecdef and proconfig=array['search_path=\"\"'] from pg_proc where oid={f})", fn + ' invoker, empty search_path')
        sql += check(f"(select array_agg(distinct a.grantee::regrole::text) from aclexplode((select proacl from pg_proc where oid={f})) a"
                     " where a.grantee<>(select proowner from pg_proc where oid=" + f + "))" + ("=array['service_role']" if 'frozen' not in fn else ' is null'),
                     fn + ' executable by service_role only' if 'frozen' not in fn else fn + ' trigger function not executable by roles')
    return sql


CHALLENGE_MEMBER = '99999999-0000-4000-8000-000000000006'
CHALLENGE_OTHER = '99999999-0000-4000-8000-000000000007'


def challenge_members_sql():
    sql = ''
    for uid, mail in [(CHALLENGE_MEMBER, 'ch@example.test'), (CHALLENGE_OTHER, 'ch2@example.test')]:
        sql += f"insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,is_anonymous) values ('{uid}','{mail}',now(),'{{\"provider\":\"google\"}}',false);\n"
        sql += f"insert into public.finance_members(user_id,email,status) values ('{uid}','{mail}','approved');\n"
    return sql


def challenge_join(request, uid=CHALLENGE_MEMBER, amount=1000000):
    return f"public.finance_challenge_join('{uid}','{request}',1,'KR_US',{amount},date '2026-12-14',now() + interval '2 days')"


def challenge_fill(side='buy', quantity=1, price=60000):
    fill = literal(json.dumps(dict(market='KR', exchange='XKRX', symbol='005930', side=side, quantity=quantity, price=price, currency='KRW', priceSource='test')))
    # v3.20.3: the API's trading window, re-checked by the database against its own clock.
    window = "jsonb_build_object('priceObservedAt',now()::text,'windowOpen',(now()-interval '1 hour')::text,'windowClose',(now()+interval '1 hour')::text,'priceNotBefore',(now()-interval '1 hour')::text)"
    return f"({fill}::jsonb || {window})"


def challenge_trade(target, request, side='buy', quantity=1, price=60000, uid=CHALLENGE_MEMBER):
    return f"public.finance_challenge_trade('{uid}',{target},'{request}',{challenge_fill(side, quantity, price)})"


def challenge_current(uid=CHALLENGE_MEMBER):
    return f"(select id from public.finance_challenges where user_id='{uid}' and status in ('active','finalizing'))"


def challenge_runtime_sql():
    # service_role reaches rows through the functions, another member's challenge stays closed, clients reach nothing.
    sql = 'begin; set local role postgres;\n' + challenge_members_sql() + 'set local role service_role;\n'
    r = lambda n: f'99999999-0000-4000-9000-0000000001{n:02d}'
    sql += check(challenge_join(r(1)) + " ? 'challenge'", 'challenge joined')
    sql += check(challenge_join(r(2)) + "->>'error'='ALREADY_RUNNING'", 'one running challenge')
    sql += check(challenge_join(r(3), uid=CHALLENGE_OTHER) + " ? 'challenge'", 'other member joins independently')
    sql += check(challenge_trade(challenge_current(), r(4), quantity=10) + " ? 'challenge'", 'buy')
    sql += check(f"public.finance_challenge_trade('{CHALLENGE_MEMBER}',{challenge_current()},'{r(10)}',({challenge_fill()} || jsonb_build_object('windowClose',(now()-interval '1 second')::text)))->>'error'='MARKET_CLOSED'", 'closed session refused')
    sql += check(f"public.finance_challenge_trade('{CHALLENGE_MEMBER}',{challenge_current()},'{r(11)}',{challenge_fill()} - 'windowClose')->>'error'='INVALID_TRADE'", 'fill without a window refused')
    sql += check(challenge_trade(challenge_current(), r(5), quantity=10) + "->>'error'='INSUFFICIENT_CASH'", 'overspend refused')
    sql += check(challenge_trade(challenge_current(), r(6), side='sell', quantity=11) + "->>'error'='OVERSELL'", 'oversell refused')
    sql += check(challenge_trade(challenge_current(), r(7), uid=CHALLENGE_OTHER) + "->>'error'='CHALLENGE_NOT_FOUND'", 'foreign trade refused')
    sql += check(f"public.finance_challenge_abandon('{CHALLENGE_OTHER}',{challenge_current()},1)->>'error'='CHALLENGE_NOT_FOUND'", 'foreign abandon refused')
    sql += check(f"public.finance_challenge_detail('{CHALLENGE_OTHER}',{challenge_current()}) is null", 'foreign detail empty')
    sql += denied('delete from public.finance_challenge_trades')
    sql += denied('update public.finance_challenge_trades set price=price')
    sql += denied('delete from public.finance_challenges')
    sql += 'reset role; set local role postgres;\n'
    claims = literal(json.dumps(dict(sub=CHALLENGE_MEMBER, role='authenticated', app_metadata=dict(provider='google'))))
    for role in ['anon', 'authenticated']:
        sql += f'set local role {role};\n'
        sql += "select set_config('request.jwt.claims'," + claims + ',true);\n'
        for name in CHALLENGE_TABLES:
            sql += denied(f'select * from public.{name}')
            sql += denied(f'delete from public.{name}')
        sql += denied(f"select public.finance_challenge_read('{CHALLENGE_MEMBER}')")
        sql += denied(f"select public.finance_challenge_due()")
        sql += denied(f"select public.finance_challenge_settle('{r(9)}','{{}}'::jsonb)")
        sql += 'reset role; set local role postgres;\n'
    return sql + 'rollback;\n'


def challenge_concurrency(sql, start):
    """Two real sessions: the second buy waits for the first, then sees the spent cash. Committed rows are removed afterwards."""
    service = 'set role service_role;\n'
    sql('set role postgres;\n' + challenge_members_sql())
    r = lambda n: f'99999999-0000-4000-9000-0000000002{n:02d}'
    sql(service + 'select ' + challenge_join(r(1)) + ';')
    holder = start('begin;\n' + service + 'select ' + challenge_trade(challenge_current(), r(2), quantity=10) + ';\nselect pg_sleep(2);\ncommit;\n')
    time.sleep(0.5)
    began = time.monotonic()
    waited = sql(service + 'select ' + challenge_trade(challenge_current(), r(3), quantity=10) + ';')
    assert holder.wait(timeout=30) == 0
    assert time.monotonic() - began > 0.8, 'the second trade did not wait for the challenge lock'
    assert 'INSUFFICIENT_CASH' in waited, 'cash spent twice'
    sql(f"delete from public.finance_members where user_id in ('{CHALLENGE_MEMBER}','{CHALLENGE_OTHER}');\n"
        f"delete from auth.users where id in ('{CHALLENGE_MEMBER}','{CHALLENGE_OTHER}');")

def valuation_catalog_sql():
    # Migration 202612200001: RLS on, restrictive deny, least privilege, invoker functions executable by service_role only.
    t = 'public.' + VALUATION_TABLE
    sql = check(f"(select relrowsecurity from pg_class where oid='{t}'::regclass)", VALUATION_TABLE + ' RLS on')
    for role in ['public', 'anon', 'authenticated']:
        sql += check(f"not exists (select 1 from aclexplode((select relacl from pg_class where oid='{t}'::regclass)) a where a.grantee="
                     + ("0" if role == 'public' else f"'{role}'::regrole") + ")", 'no valuation table grant to ' + role)
    sql += check(f"(select array_agg(a.privilege_type::text order by a.privilege_type) from aclexplode((select relacl from pg_class where oid='{t}'::regclass)) a"
                 f" where a.grantee='service_role'::regrole)=array['INSERT','SELECT','UPDATE']", VALUATION_TABLE + ' service_role least privilege (no delete)')
    sql += check(f"not exists (select 1 from pg_attribute where attrelid='{t}'::regclass and attacl is not null)", 'no column grants on ' + VALUATION_TABLE)
    for fn in VALUATION_FUNCTIONS:
        f = f"'public.{fn}'::regprocedure"
        sql += check(f"(select not prosecdef and proconfig=array['search_path=\"\"'] from pg_proc where oid={f})", fn + ' invoker, empty search_path')
        sql += check(f"(select array_agg(distinct a.grantee::regrole::text) from aclexplode((select proacl from pg_proc where oid={f})) a"
                     " where a.grantee<>(select proowner from pg_proc where oid=" + f + "))=array['service_role']", fn + ' executable by service_role only')
    return sql


def valuation_runtime_sql():
    """Owner separation, one row per day, completed days stable, revision check, ledgers untouched, clients locked out."""
    a, b = CHALLENGE_MEMBER, CHALLENGE_OTHER
    r = lambda n: f'99999999-0000-4000-9000-0000000004{n:02d}'
    account = portfolio_account('paper', a)
    revision = f"(select revision from public.finance_portfolio_accounts where id={account})"
    def save(uid, expected, total, fingerprint='a', status='complete'):
        entry = dict(date='2026-12-01', status=status, total=total, stockValue=0, cash=total, netFlow=total, hash=fingerprint * 64)
        if status != 'complete':
            entry['reason'] = 'KR_CLOSE_PENDING'
        return f"public.finance_valuation_save('{uid}','paper',{account},{expected},{literal(json.dumps([entry]))}::jsonb)"
    sql = 'begin; set local role postgres;\n' + challenge_members_sql() + 'set local role service_role;\n'
    sql += check(f"public.finance_portfolio_read('{a}') ? 'paper'", 'valuation fixture accounts')
    sql += check(portfolio_topup(r(1), uid=a, account=account) + " ? 'account'", 'valuation fixture top-up')
    sql += check("jsonb_array_length(public.finance_valuation_targets())=1", 'only accounts with records are listed')
    sql += check(save(a, revision, None, status='pending') + "->>'saved'='1'", 'pending day stored')
    sql += check(save(a, revision, 100) + "->>'saved'='1'", 'pending day completed by a retry')
    sql += check(save(a, revision, 999) + "->>'saved'='0'", 'completed day with the same ledger is not rewritten')
    sql += check("(select count(*)=1 and min(total_krw)=100 from public.finance_account_valuations)", 'one row per day')
    sql += check(save(a, revision, 200, fingerprint='b') + "->>'saved'='1'", 'a changed ledger recalculates the day')
    sql += check(save(a, '0', 300) + "->>'error'='REVISION_CONFLICT'", 'stale revision refused')
    sql += check(save(b, revision, 300) + "->>'error'='ACCOUNT_NOT_FOUND'", 'foreign account refused')
    sql += check(f"jsonb_array_length(public.finance_valuation_read('{a}','paper')->'rows')=1", 'owner reads the series')
    sql += check(f"jsonb_array_length(public.finance_valuation_read('{b}','paper')->'rows')=0", 'other member reads nothing')
    sql += check(f"public.finance_valuation_read('{b}','challenge',{account})->>'error'='ACCOUNT_NOT_FOUND'", 'foreign id refused')
    sql += denied('delete from public.finance_account_valuations')
    sql += 'reset role; set local role postgres;\n'
    claims = literal(json.dumps(dict(sub=a, role='authenticated', app_metadata=dict(provider='google'))))
    for role in ['anon', 'authenticated']:
        sql += f'set local role {role};\n'
        sql += "select set_config('request.jwt.claims'," + claims + ',true);\n'
        sql += denied('select * from public.finance_account_valuations')
        sql += denied('delete from public.finance_account_valuations')
        sql += denied(f"select public.finance_valuation_read('{a}','paper')")
        sql += denied("select public.finance_valuation_targets()")
        sql += 'reset role; set local role postgres;\n'
    return sql + 'rollback;\n'


JOURNAL_MEMBER = '99999999-0000-4000-8000-000000000008'
JOURNAL_OTHER = '99999999-0000-4000-8000-000000000009'


def journal_catalog_sql():
    # Migration 202612190001: RLS on, restrictive deny, least privilege, invoker functions executable by service_role only.
    sql = ''
    for name in JOURNAL_TABLES:
        t = 'public.' + name
        sql += check(f"(select relrowsecurity from pg_class where oid='{t}'::regclass)", name + ' RLS on')
        for role in ['public', 'anon', 'authenticated']:
            sql += check(f"not exists (select 1 from aclexplode((select relacl from pg_class where oid='{t}'::regclass)) a where a.grantee="
                         + ("0" if role == 'public' else f"'{role}'::regrole") + ")", 'no journal table grant to ' + role)
        sql += check(f"(select array_agg(a.privilege_type::text order by a.privilege_type) from aclexplode((select relacl from pg_class where oid='{t}'::regclass)) a"
                     f" where a.grantee='service_role'::regrole)={JOURNAL_GRANTS[name]}", name + ' service_role least privilege (no delete)')
        sql += check(f"not exists (select 1 from pg_attribute where attrelid='{t}'::regclass and attacl is not null)", 'no column grants on ' + name)
    for fn in JOURNAL_FUNCTIONS:
        f = f"'public.{fn}'::regprocedure"
        sql += check(f"(select not prosecdef and proconfig=array['search_path=\"\"'] from pg_proc where oid={f})", fn + ' invoker, empty search_path')
        sql += check(f"(select array_agg(distinct a.grantee::regrole::text) from aclexplode((select proacl from pg_proc where oid={f})) a"
                     " where a.grantee<>(select proowner from pg_proc where oid=" + f + "))=array['service_role']", fn + ' executable by service_role only')
    return sql


def journal_runtime_sql():
    """Owner separation, link ownership, validation, idempotency, revisions, soft delete, ledgers untouched, clients locked out. Any failed check aborts."""
    a, b = JOURNAL_MEMBER, JOURNAL_OTHER
    r = lambda n: f'99999999-0000-4000-9000-0000000003{n:02d}'
    save = lambda uid, action, target, expected, request, entry: f"public.finance_journal_save('{uid}','{action}',{target},{expected},{request},{literal(json.dumps(entry)) if isinstance(entry, dict) else entry}::jsonb)"
    new = lambda uid, request, entry: save(uid, 'create', 'null', 'null', f"'{request}'", entry)
    err = lambda call, code: check(call + f"->>'error'='{code}'", f'journal {code}')
    sql = 'begin; set local role postgres;\n'
    for uid, mail in [(a, 'jr@example.test'), (b, 'jr2@example.test')]:
        sql += f"insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,is_anonymous) values ('{uid}','{mail}',now(),'{{\"provider\":\"google\"}}',false);\n"
        sql += f"insert into public.finance_members(user_id,email,status) values ('{uid}','{mail}','approved');\n"
    sql += 'set local role service_role;\n'
    # Ledger fixtures: a practice buy for each member and a challenge buy for the first.
    for uid, n in [(a, 1), (b, 2)]:
        sql += check(f"public.finance_portfolio_read('{uid}') ? 'paper'", 'accounts opened')
        sql += check(portfolio_topup(r(n), uid=uid, account=portfolio_account('paper', uid)) + " ? 'account'", 'journal fixture top-up')
        sql += check(portfolio_trade(r(n + 2), uid=uid, account=portfolio_account('paper', uid)) + " ? 'account'", 'journal fixture buy')
    sql += check(challenge_join(r(5), uid=a) + " ? 'challenge'", 'journal fixture challenge')
    sql += check(challenge_join(r(6), uid=b) + " ? 'challenge'", 'journal fixture challenge (other member)')
    sql += check(challenge_trade(challenge_current(a), r(7), uid=a) + " ? 'challenge'", 'journal fixture challenge buy')
    sql += check(challenge_trade(challenge_current(b), r(8), uid=b) + " ? 'challenge'", 'journal fixture challenge buy (other member)')
    ptrade = lambda uid: f"(select t.id from public.finance_portfolio_transactions t join public.finance_portfolio_accounts p on p.id=t.account_id where p.user_id='{uid}' and p.kind='paper' limit 1)"
    ctrade = lambda uid: f"(select t.id from public.finance_challenge_trades t join public.finance_challenges c on c.id=t.challenge_id where c.user_id='{uid}' limit 1)"
    ledgers = ("(select md5(coalesce((select string_agg(md5(t::text),'' order by t.id::text) from public.finance_portfolio_transactions t),'') || "
               "coalesce((select string_agg(md5(t::text),'' order by t.id::text) from public.finance_challenge_trades t),'') || "
               "coalesce((select string_agg(md5(t::text),'' order by t.id::text) from public.finance_portfolio_cash_ledger t),'')))")
    sql += f"select set_config('journal.ledgers',{ledgers},true);\n"
    count = lambda uid: f"(public.finance_journal_list('{uid}')->>'total')::int"

    # Create, repeat, and changed content under a used request id.
    sql += check(new(a, r(10), dict(accountKind='real', title='one line', tags=['a', 'b'])) + " ? 'entry'", 'standalone entry saved')
    sql += check(f"{count(a)}=1 and {count(b)}=0", 'entries are per member')
    sql += check(new(a, r(10), dict(accountKind='real', title='one line', tags=['a', 'b'])) + "->'entry'->>'id'=(select id::text from public.finance_journal_entries where request_id='" + r(10) + "')", 'same request, same content: the stored entry is returned')
    sql += check("(select count(*)=1 from public.finance_journal_entries where request_id='" + r(10) + "')", 'repeated request recorded once')
    sql += err(new(a, r(10), dict(accountKind='real', title='other content')), 'REQUEST_CHANGED')
    sql += check("(select title='one line' from public.finance_journal_entries where request_id='" + r(10) + "')", 'changed content under a used request changes nothing')
    sql += check(new(b, r(10), dict(accountKind='real', title='other member')) + " ? 'entry'", 'the same request id belongs to each member separately')
    # Rejected input.
    sql += err(new(a, r(11), dict(accountKind='real', title='  ')), 'EMPTY_ENTRY')
    sql += err(new(a, r(12), dict(accountKind='real', title='x', basisDate='2999-01-01')), 'FUTURE_DATE')
    sql += err(new(a, r(13), dict(accountKind='other', title='x')), 'INVALID_ENTRY')
    sql += err(new(a, r(14), dict(accountKind='real', title=5)), 'INVALID_ENTRY')
    sql += err(new(a, r(15), dict(accountKind='real', note='x' * 2001)), 'INVALID_ENTRY')
    sql += err(new(a, r(16), dict(accountKind='real', title='x', symbol='AAPL')), 'INVALID_ENTRY')
    sql += err(new(a, r(17), dict(accountKind='real', title='x', tags=[str(i) for i in range(9)])), 'INVALID_ENTRY')
    sql += err(new(a, r(18), dict(accountKind='real', title='x', tags=['y' * 21])), 'INVALID_ENTRY')
    sql += check("(select count(*)=1 from public.finance_journal_entries where user_id='" + a + "')", 'rejected input stored nothing')
    # Links: own trades only, matching the account kind; the stock comes from the trade.
    sql += check(new(a, r(20), dict(accountKind='paper', reason='reason text', market='US', exchange='XNAS', symbol='FAKE')).replace("::jsonb)", "::jsonb || jsonb_build_object('tradeId'," + ptrade(a) + "))") + "->'entry'->>'symbol'='005930'", 'own practice trade linked, stock taken from the trade')
    sql += err(new(a, r(21), 'jsonb_build_object(\'accountKind\',\'real\',\'reason\',\'r\',\'tradeId\',' + ptrade(a) + ')'), 'TRADE_NOT_FOUND')
    sql += err(new(a, r(22), 'jsonb_build_object(\'accountKind\',\'paper\',\'reason\',\'r\',\'tradeId\',' + ptrade(b) + ')'), 'TRADE_NOT_FOUND')
    sql += err(new(a, r(23), 'jsonb_build_object(\'accountKind\',\'challenge\',\'reason\',\'r\',\'tradeId\',' + ptrade(a) + ')'), 'TRADE_NOT_FOUND')
    sql += check(new(a, r(24), 'jsonb_build_object(\'accountKind\',\'challenge\',\'reason\',\'r\',\'tradeId\',' + ctrade(a) + ')') + " ? 'entry'", 'own challenge trade linked')
    sql += err(new(a, r(25), 'jsonb_build_object(\'accountKind\',\'challenge\',\'reason\',\'r\',\'tradeId\',' + ctrade(b) + ')'), 'TRADE_NOT_FOUND')
    sql += err(new(a, r(26), 'jsonb_build_object(\'accountKind\',\'paper\',\'reason\',\'r\',\'tradeId\',' + ctrade(a) + ')'), 'TRADE_NOT_FOUND')
    # Update: revision, ownership.
    entry = "(select id from public.finance_journal_entries where request_id='" + r(10) + "' and user_id='" + a + "')"
    sql += check(save(a, 'update', entry, '1', 'null', dict(accountKind='real', title='edited', review='retro')) + "->'entry'->>'revision'='2'", 'update bumps the revision')
    sql += err(save(a, 'update', entry, '1', 'null', dict(accountKind='real', title='stale screen')), 'REVISION_CONFLICT')
    sql += err(save(b, 'update', entry, '2', 'null', dict(accountKind='real', title='intruder')), 'ENTRY_NOT_FOUND')
    sql += check("(select title='edited' from public.finance_journal_entries where id=" + entry + ")", 'a stale or foreign update changes nothing')
    sql += err(f"public.finance_journal_delete('{b}',{entry},2)", 'ENTRY_NOT_FOUND')
    sql += check(f"{count(b)}=1 and (public.finance_journal_list('{a}','{{\"q\":\"retro\"}}')->>'total')::int=1 and (public.finance_journal_list('{a}','{{\"q\":\"%\"}}')->>'total')::int=0", 'list isolation and escaped search')
    # Delete keeps the row: a repeated create cannot bring the entry back.
    sql += check(f"public.finance_journal_delete('{a}',{entry},2)->>'deleted'='true' and public.finance_journal_delete('{a}',{entry},2)->>'deleted'='true'", 'delete is repeatable')
    sql += err(new(a, r(10), dict(accountKind='real', title='one line', tags=['a', 'b'])), 'REQUEST_REUSED')
    sql += check("(select deleted_at is not null from public.finance_journal_entries where id=" + entry + ") and (public.finance_journal_list('" + a + "')->>'total')::int=2", 'deleted entries stay hidden')
    sql += check("(select count(*) from public.finance_members where user_id in ('" + a + "','" + b + "'))=2", 'members untouched')
    sql += check(f"{ledgers}=current_setting('journal.ledgers')", 'no trade, memo or cash row of any ledger changed')
    # Direct access: service_role cannot delete rows; clients reach nothing.
    sql += denied('delete from public.finance_journal_entries')
    sql += 'reset role; set local role postgres;\n'
    claims = literal(json.dumps(dict(sub=a, role='authenticated', app_metadata=dict(provider='google'))))
    for role in ['anon', 'authenticated']:
        sql += f'set local role {role};\n'
        sql += "select set_config('request.jwt.claims'," + claims + ',true);\n'
        for stmt in ['select * from public.finance_journal_entries', 'delete from public.finance_journal_entries', 'update public.finance_journal_entries set note=\'x\'',
                     'insert into public.finance_journal_entries(user_id) values (\'' + a + '\')']:
            sql += denied(stmt)
        sql += denied(f"select public.finance_journal_list('{a}')")
        sql += denied(f"select public.finance_journal_save('{a}','create',null,null,'{r(90)}','{{\"accountKind\":\"real\",\"title\":\"x\"}}'::jsonb)")
        sql += denied(f"select public.finance_journal_delete('{a}',gen_random_uuid(),1)")
        sql += 'reset role; set local role postgres;\n'
    return sql + 'rollback;\n'


def observation_server_sql():
    # The server has no direct table grant: it writes observations only through the SECURITY DEFINER filing RPC.
    # The grant mirrors the Phase 19 write reopening and is rolled back.
    payload = financial_payload()
    body = literal(json.dumps(dict(mode='observed', instrument=payload['instrument'], report=payload['reports'][0])))
    sql = 'begin; set local role postgres; grant execute on function public.finance_store_annual_filing(jsonb) to service_role;\n'
    sql += 'set local role service_role;\n'
    sql += check('public.finance_store_annual_filing(' + body + "::jsonb)->>'status'='stored'", 'service filing RPC')
    sql += denied('select * from public.finance_annual_filing_observations')
    sql += 'reset role; set local role postgres;\n'
    sql += check("(select count(*)=1 from public.finance_annual_filing_observations where corp_code='99900001')", 'observation recorded')
    return sql + 'rollback;\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-data', type=Path)
    parser.add_argument('--database')
    parser.add_argument('--admin')
    args = parser.parse_args()
    if args.source_data and not (args.database and args.admin):
        parser.error('Restored-copy mode requires explicit --database and --admin')
    if os.geteuid() == 0:
        raise SystemExit('Run as a non-root development user')
    os.umask(0o077)
    pg = Path(subprocess.check_output(['pg_config', '--bindir'], text=True).strip())
    trial = Path(tempfile.mkdtemp(prefix='finance-sec-', dir='/tmp'))
    sock = trial / 'socket'
    sock.mkdir(mode=0o700)
    data = trial / 'data'
    env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
    env.update(PGHOST=str(sock), PGPORT='55443', PGDATABASE=args.database if args.source_data else 'postgres',
               PGUSER=args.admin if args.source_data else 'sec_bootstrap', PGOPTIONS='-c timezone=UTC',
               PGAPPNAME='finance-sec-local-only')
    summary = dict(scope='RESTORED_COPY_EXCLUDING_VAULT' if args.source_data else 'SYNTHETIC_NATIVE_PG',
                   testedAt=datetime.now(timezone.utc).isoformat(),
                   productionWrites=0, productionMigrationApplied=False, status='FAIL', serverStopped=False,
                   securityMigrationSha256=hashlib.sha256(SEC.read_bytes()).hexdigest())
    print('PRIVATE_TRIAL=' + str(trial), flush=True)

    def run(command, sql=None, expect=None):
        r = subprocess.run(command, input=sql, text=True, env=env, capture_output=True, timeout=120)
        with (trial / 'private.log').open('a') as log:
            log.write(r.stdout + r.stderr)
        if expect:
            if r.returncode == 0 or expect not in r.stderr:
                raise RuntimeError('Expected specific failure absent: ' + expect)
        elif r.returncode:
            raise RuntimeError('Local command failed; see private.log: ' + command[0])
        return r.stdout

    def sql(text, expect=None):
        return run([str(pg / 'psql'), '-XqAtw', '-v', 'ON_ERROR_STOP=1'], text, expect)

    def start(text):
        process = subprocess.Popen([str(pg / 'psql'), '-XqAtw', '-v', 'ON_ERROR_STOP=1'], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, text=True, env=env)
        process.stdin.write(text)
        process.stdin.close()
        return process

    def schema():
        s = run([str(pg / 'pg_dump'), '-w', '--schema-only'])
        return '\n'.join(x for x in s.splitlines() if not x.startswith(('\\restrict', '\\unrestrict', '--')))

    def evidence():
        return json.loads(sql("""select jsonb_build_object(
 'serverVersion',current_setting('server_version'),
 'roles',(select jsonb_agg(jsonb_build_object('name',rolname,'superuser',rolsuper,'bypassRls',rolbypassrls)) from pg_roles where rolname in ('postgres','anon','authenticated','service_role','authenticator')),
 'view',(select jsonb_build_object('name',c.oid::regclass::text,'owner',c.relowner::regrole::text,'acl',c.relacl,'options',c.reloptions,'definition',pg_get_viewdef(c.oid,true)) from pg_class c where c.oid='public.finance_published_fundamentals'::regclass),
 'eventFunction',(select jsonb_build_object('owner',proowner::regrole::text,'acl',proacl,'securityDefiner',prosecdef,'config',proconfig) from pg_proc where oid='public.rls_auto_enable()'::regprocedure),
 'eventTrigger',(select jsonb_build_object('name',evtname,'owner',evtowner::regrole::text,'enabled',evtenabled,'function',evtfoid::regprocedure::text) from pg_event_trigger where evtname='ensure_rls'),
 'effectiveAccess',(select jsonb_agg(jsonb_build_object('role',rolname,'viewSelect',has_table_privilege(oid,'public.finance_published_fundamentals','SELECT'),'viewAnyColumn',has_any_column_privilege(oid,'public.finance_published_fundamentals','SELECT'),'authUsersSelect',has_table_privilege(oid,'auth.users','SELECT'),'autoRlsExecute',has_function_privilege(oid,'public.rls_auto_enable()','EXECUTE'))) from pg_roles where rolname in ('postgres','anon','authenticated','service_role')),
 'financeRls',(select jsonb_agg(jsonb_build_object('table',c.relname,'enabled',c.relrowsecurity,'forced',c.relforcerowsecurity,'policyCount',(select count(*) from pg_policy p where p.polrelid=c.oid))) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname like 'finance_%' and c.relkind in ('r','p'))
);"""))

    def fingerprint():
        # Retain hashes only, never user data in a repository artifact.
        return sql("""select format($fmt$select %L,count(*),md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' order by md5(to_jsonb(t)::text)),'')) from %I.%I t;$fmt$,n.nspname||'.'||c.relname,n.nspname,c.relname)
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where c.relkind='r' and (n.nspname in ('auth','supabase_migrations') or (n.nspname='public' and c.relname like 'finance_%')) order by n.nspname,c.relname;
\\gexec
""")

    started = False
    try:
        if args.source_data:
            source = args.source_data.resolve()
            if (source / 'postmaster.pid').exists() or (source / 'PG_VERSION').read_text().strip() != '17':
                raise RuntimeError('Source must be a stopped verified PostgreSQL 17 restore')
            shutil.copytree(source, data)
        else:
            run([str(pg / 'initdb'), '-D', str(data), '-U', 'sec_bootstrap', '--auth-local=trust', '--auth-host=reject', '--no-locale'])
        run([str(pg / 'pg_ctl'), '-D', str(data), '-l', str(trial / 'server-private.log'), '-o',
             "-c listen_addresses='' -c unix_socket_directories='" + str(sock) + "' -p 55443 -c shared_buffers=64MB -c max_connections=10 -c max_parallel_workers=0 -c shared_preload_libraries=pg_stat_statements", 'start'])
        started = True
        if not args.source_data:
            sql((HERE / 'security-fixture.sql').read_text())
            for name in ['202611210001_finance_members.sql', '202611210002_finance_member_service_grants.sql',
                         '202611230001_finance_member_watchlist.sql', '202611280001_finance_storage.sql']:
                sql('set role postgres;\n' + (MIGRATIONS / name).read_text())
        # The managed source may have direct grants absent in the CI fixture.
        audit = sql((HERE / 'security-audit.sql').read_text()) if args.source_data else ''
        (trial / 'audit-before-private.txt').write_text(audit)
        baseline, before_data = schema(), fingerprint()
        before_evidence = evidence()
        # EXECUTE ACL exposure does not mean an event-trigger function can be
        # invoked as an ordinary SQL/RPC function, even before hardening.
        sql("set role anon; select public.rls_auto_enable();", 'trigger functions can only be called as triggers')
        summary['baselineDirectEventCallAlreadyProtocolBlocked'] = 'PASS'
        original = SEC.read_text()
        failure = re.sub(r'\ncommit;\s*$', '\nselect 1/0;\ncommit;\n', original)
        sql('set role postgres;\n' + failure, 'division by zero')
        assert schema() == baseline and fingerprint() == before_data
        summary['injectedFailureRollback'] = 'PASS'
        sql('set role postgres;\n' + original)
        secured = schema()
        assert fingerprint() == before_data
        sql(runtime_sql())
        assert schema() == secured and fingerprint() == before_data
        summary['nativeRolesRpcMetricsWatchlistAuthDenialAutoRls'] = 'PASS'
        summary['dataAndFixtureRollback'] = 'PASS'
        if args.source_data:
            (trial / 'audit-after-private.txt').write_text(sql((HERE / 'security-audit.sql').read_text()))
        (trial / 'catalog-evidence.json').write_text(json.dumps(dict(before=before_evidence, after=evidence()), indent=2) + '\n')
        sql('set role postgres;\n' + (HERE / 'security-rollback.sql').read_text())
        assert schema() == baseline and fingerprint() == before_data
        summary['explicitRollbackDefinitionAclData'] = 'PASS'
        # Unexpected inherited SELECT must abort the migration, without widening
        # the change to unrelated roles. Test with the real role machinery.
        sql('create role sec_drift; grant select on public.finance_published_fundamentals to sec_drift; grant sec_drift to authenticated;')
        drift = schema()
        sql('set role postgres;\n' + original, 'Unexpected inherited access for authenticated')
        assert schema() == drift and fingerprint() == before_data
        sql('revoke sec_drift from authenticated; drop owned by sec_drift; drop role sec_drift;')
        assert schema() == baseline
        summary['inheritedAccessFailsClosed'] = 'PASS'
        # Explicit column grants survive a table-only REVOKE. Exercise PUBLIC,
        # anon, authenticated and service_role, including WITH GRANT OPTION.
        sql('set role postgres; grant select(snapshot_id) on public.finance_published_fundamentals to public; grant select(metrics) on public.finance_published_fundamentals to anon,authenticated,service_role with grant option;')
        sql('set role postgres;\n' + original)
        for role in ['anon', 'authenticated', 'service_role']:
            sql('set role ' + role + ';\n' + denied('select metrics from public.finance_published_fundamentals'))
        sql('set role postgres;\n' + (HERE / 'security-rollback.sql').read_text())
        assert schema() == baseline and fingerprint() == before_data
        summary['explicitColumnGrantsAndGrantOptionsRemoved'] = 'PASS'
        sql('create role sec_column_drift; grant select(metrics) on public.finance_published_fundamentals to sec_column_drift; grant sec_column_drift to authenticated;')
        column_drift = schema()
        sql('set role postgres;\n' + original, 'Unexpected inherited access for authenticated')
        assert schema() == column_drift and fingerprint() == before_data
        sql('revoke sec_column_drift from authenticated; drop owned by sec_column_drift; drop role sec_column_drift;')
        assert schema() == baseline
        summary['inheritedColumnAccessFailsClosed'] = 'PASS'
        sql('set role postgres;\n' + original)
        migration_order()
        summary['denyMigrationSha256'] = DENY_SHA256
        summary['migrationOrderAndDenyIntegrity'] = 'PASS'
        # Production state: SEC pre-applied. Without 202611300001 the deny migration must fail and create nothing.
        if sql("select to_regclass('public.finance_annual_filing_observations') is null").strip() == 't':
            secured, before_deny = schema(), fingerprint()
            sql('set role postgres;\n' + DENY.read_text(), 'Missing table finance_annual_filing_observations')
            assert schema() == secured and fingerprint() == before_deny
            summary['missingPhase18FailsClosed'] = 'PASS'
            sql('set role postgres;\n' + PHASE18.read_text())
        assert sql("select to_regclass('public.finance_annual_filing_observations') is not null").strip() == 't'
        acl = "select string_agg(relname||':'||relrowsecurity||':'||coalesce(relacl::text,''),';' order by relname) from pg_class where relnamespace='public'::regnamespace and relname like 'finance_%' and relkind in ('r','v')"
        acl_before, data_before_deny = sql(acl), fingerprint()
        sql('set role postgres;\n' + DENY.read_text())
        assert sql(acl) == acl_before and fingerprint() == data_before_deny
        sql(deny_result_sql())
        sql(runtime_sql())
        sql(observation_server_sql())
        sql(deny_policy_sql())
        sql('set role postgres;\n' + DENY.read_text(), 'Unexpected existing policy')
        assert fingerprint() == data_before_deny
        summary['explicitClientDenyOnEightTables'] = 'PASS'
        # Workspace migration 202612100001 (prepared, never applied to production) on top of the deny state.
        before_ws, before_ws_data, before_ws_acl = schema(), fingerprint(), sql(acl)
        failure = re.sub(r'\ncommit;\s*$', '\nselect 1/0;\ncommit;\n', WORKSPACE.read_text())
        sql('set role postgres;\n' + failure, 'division by zero')
        assert schema() == before_ws and fingerprint() == before_ws_data
        sql('set role postgres;\n' + WORKSPACE.read_text())
        # fingerprint() lists one query and one result line per table: existing tables unchanged, the new table empty.
        ws_print = fingerprint().splitlines()
        assert [x for x in ws_print if WORKSPACE_TABLE not in x] == before_ws_data.splitlines()
        assert [x for x in ws_print if x.startswith('public.' + WORKSPACE_TABLE + '|')] == ['public.' + WORKSPACE_TABLE + '|0|' + hashlib.md5(b'').hexdigest()]
        assert re.sub(WORKSPACE_TABLE + r':[^;]*;?', '', sql(acl)) == before_ws_acl, 'workspace migration changed existing tables'
        sql(deny_result_sql(DENY_TABLES + [WORKSPACE_TABLE], 'eight existing deny policies plus workspace'))
        sql(workspace_catalog_sql())
        sql(workspace_runtime_sql())
        sql(deny_policy_sql([WORKSPACE_TABLE]))
        sql(runtime_sql())
        after_ws, after_ws_data = schema(), fingerprint()
        sql('set role postgres;\n' + WORKSPACE.read_text(), 'finance_member_workspace already exists')
        sql('set role postgres;\n' + DENY.read_text(), 'Unexpected existing policy')
        assert schema() == after_ws and fingerprint() == after_ws_data
        sql('set role postgres;\n' + (HERE / 'workspace/rollback-202612100001.sql').read_text())
        assert schema() == before_ws and fingerprint() == before_ws_data and sql(acl) == before_ws_acl
        summary['workspaceMigrationSha256'] = hashlib.sha256(WORKSPACE.read_bytes()).hexdigest()
        summary['workspaceMigrationRlsGrantsDenyCompatibleRollback'] = 'PASS'
        # Consent migration 202612150001 (prepared, never applied to production) on top of the deny state.
        before_c, before_c_data, before_c_acl = schema(), fingerprint(), sql(acl)
        failure = re.sub(r'\ncommit;\s*$', '\nselect 1/0;\ncommit;\n', CONSENT.read_text())
        sql('set role postgres;\n' + failure, 'division by zero')
        assert schema() == before_c and fingerprint() == before_c_data
        sql('set role postgres;\n' + CONSENT.read_text())
        c_print = fingerprint().splitlines()
        assert [x for x in c_print if 'finance_member_analytics_consent' not in x] == before_c_data.splitlines()
        sql(deny_result_sql(DENY_TABLES + CONSENT_TABLES, 'eight existing deny policies plus consent'))
        sql(consent_catalog_sql())
        sql(consent_runtime_sql())
        sql(deny_policy_sql(CONSENT_TABLES))
        sql(runtime_sql())
        after_c, after_c_data = schema(), fingerprint()
        sql('set role postgres;\n' + CONSENT.read_text(), 'finance_member_analytics_consent already exists')
        assert schema() == after_c and fingerprint() == after_c_data
        sql('set role postgres;\n' + (HERE / 'consent/rollback-202612150001.sql').read_text())
        assert schema() == before_c and fingerprint() == before_c_data and sql(acl) == before_c_acl
        summary['consentMigrationSha256'] = hashlib.sha256(CONSENT.read_bytes()).hexdigest()
        summary['consentMigrationRlsGrantsDenyCompatibleRollback'] = 'PASS'
        # Portfolio migration 202612160001 (prepared, never applied to production) on top of the deny state.
        before_p, before_p_data, before_p_acl = schema(), fingerprint(), sql(acl)
        failure = re.sub(r'\ncommit;\s*$', '\nselect 1/0;\ncommit;\n', PORTFOLIO.read_text())
        sql('set role postgres;\n' + failure, 'division by zero')
        assert schema() == before_p and fingerprint() == before_p_data
        sql('set role postgres;\n' + PORTFOLIO.read_text())
        p_print = fingerprint().splitlines()
        assert [x for x in p_print if 'finance_portfolio_' not in x] == before_p_data.splitlines()
        sql(deny_result_sql(DENY_TABLES + PORTFOLIO_TABLES, 'eight existing deny policies plus portfolio'))
        sql(portfolio_catalog_sql())
        sql(portfolio_runtime_sql())
        sql(deny_policy_sql(PORTFOLIO_TABLES))
        portfolio_concurrency(sql, start)
        assert fingerprint().splitlines() == p_print, 'concurrency fixtures left rows behind'
        sql(runtime_sql())
        after_p, after_p_data = schema(), fingerprint()
        sql('set role postgres;\n' + PORTFOLIO.read_text(), 'finance_portfolio_accounts already exists')
        assert schema() == after_p and fingerprint() == after_p_data
        sql('set role postgres;\n' + (HERE / 'portfolio/rollback-202612160001.sql').read_text())
        assert schema() == before_p and fingerprint() == before_p_data and sql(acl) == before_p_acl
        summary['portfolioMigrationSha256'] = hashlib.sha256(PORTFOLIO.read_bytes()).hexdigest()
        summary['portfolioMigrationRlsGrantsDenyConcurrencyRollback'] = 'PASS'
        # Challenge migration 202612170001 (prepared, never applied to production) on top of the deny state.
        before_h, before_h_data, before_h_acl = schema(), fingerprint(), sql(acl)
        failure = re.sub(r'\ncommit;\s*$', '\nselect 1/0;\ncommit;\n', CHALLENGE.read_text())
        sql('set role postgres;\n' + failure, 'division by zero')
        assert schema() == before_h and fingerprint() == before_h_data
        sql('set role postgres;\n' + CHALLENGE.read_text())
        h_print = fingerprint().splitlines()
        assert [x for x in h_print if 'finance_challenge' not in x] == before_h_data.splitlines()
        sql(deny_result_sql(DENY_TABLES + CHALLENGE_TABLES, 'eight existing deny policies plus challenge'))
        sql('set role postgres;\n' + CHALLENGE_GUARD.read_text())
        sql(challenge_catalog_sql())
        sql(challenge_runtime_sql())
        sql(deny_policy_sql(CHALLENGE_TABLES))
        challenge_concurrency(sql, start)
        assert fingerprint().splitlines() == h_print, 'challenge concurrency fixtures left rows behind'
        after_h, after_h_data = schema(), fingerprint()
        sql('set role postgres;\n' + CHALLENGE.read_text(), 'finance_challenges already exists')
        assert schema() == after_h and fingerprint() == after_h_data
        sql('set role postgres;\n' + CHALLENGE_GUARD.read_text())  # create or replace: applying twice changes nothing
        assert schema() == after_h and fingerprint() == after_h_data
        sql('set role postgres;\n' + (HERE / 'challenge/rollback-202612180001.sql').read_text())
        sql('set role postgres;\n' + (HERE / 'challenge/rollback-202612170001.sql').read_text())
        assert schema() == before_h and fingerprint() == before_h_data and sql(acl) == before_h_acl
        summary['challengeMigrationSha256'] = hashlib.sha256(CHALLENGE.read_bytes()).hexdigest()
        summary['challengeGuardMigrationSha256'] = hashlib.sha256(CHALLENGE_GUARD.read_bytes()).hexdigest()
        summary['challengeMigrationRlsGrantsDenyConcurrencyRollback'] = 'PASS'
        # Journal migration 202612190001 (prepared, never applied to production). It reads the portfolio and challenge ledgers for the
        # ownership check of a link, so those are applied first (as in production) and everything is rolled back in reverse order.
        before_j, before_j_data, before_j_acl = schema(), fingerprint(), sql(acl)
        for earlier in (PORTFOLIO, CHALLENGE, CHALLENGE_GUARD):
            sql('set role postgres;\n' + earlier.read_text())
        before_jm, before_jm_data = schema(), fingerprint()
        failure = re.sub(r'\ncommit;\s*$', '\nselect 1/0;\ncommit;\n', JOURNAL.read_text())
        sql('set role postgres;\n' + failure, 'division by zero')
        assert schema() == before_jm and fingerprint() == before_jm_data
        sql('set role postgres;\n' + JOURNAL.read_text())
        assert [x for x in fingerprint().splitlines() if 'finance_journal' not in x] == before_jm_data.splitlines()
        sql(deny_result_sql(DENY_TABLES + PORTFOLIO_TABLES + CHALLENGE_TABLES + JOURNAL_TABLES, 'eight existing deny policies plus portfolio, challenge and journal'))
        sql(journal_catalog_sql())
        sql(journal_runtime_sql())
        sql(deny_policy_sql(JOURNAL_TABLES))
        assert sql("select count(*) from public.finance_journal_entries").strip() == '0', 'journal fixtures left rows behind'
        after_jm = schema()
        sql('set role postgres;\n' + JOURNAL.read_text(), 'finance_journal_entries already exists')
        assert schema() == after_jm
        journal_rollback = 'set role postgres;\n' + (HERE / 'journal/rollback-202612190001.sql').read_text()
        sql(journal_rollback)
        assert schema() == before_jm and fingerprint() == before_jm_data
        sql('set role postgres;\n' + JOURNAL.read_text())  # applying again after the rollback works
        assert schema() == after_jm
        sql(journal_rollback)
        sql('set role postgres;\n' + (HERE / 'challenge/rollback-202612180001.sql').read_text())
        sql('set role postgres;\n' + (HERE / 'challenge/rollback-202612170001.sql').read_text())
        sql('set role postgres;\n' + (HERE / 'portfolio/rollback-202612160001.sql').read_text())
        assert schema() == before_j and fingerprint() == before_j_data and sql(acl) == before_j_acl
        summary['journalMigrationSha256'] = hashlib.sha256(JOURNAL.read_bytes()).hexdigest()
        summary['journalMigrationRlsGrantsDenyOwnershipIdempotencyRollbackReapply'] = 'PASS'
        # Daily valuation migration 202612200001 (prepared, never applied to production). Reads the portfolio and challenge ledgers.
        for earlier in (PORTFOLIO, CHALLENGE, CHALLENGE_GUARD):
            sql('set role postgres;\n' + earlier.read_text())
        before_v, before_v_data = schema(), fingerprint()
        failure = re.sub(r'\ncommit;\s*$', '\nselect 1/0;\ncommit;\n', VALUATION.read_text())
        sql('set role postgres;\n' + failure, 'division by zero')
        assert schema() == before_v and fingerprint() == before_v_data
        sql('set role postgres;\n' + VALUATION.read_text())
        assert [x for x in fingerprint().splitlines() if VALUATION_TABLE not in x] == before_v_data.splitlines()
        sql(deny_result_sql(DENY_TABLES + PORTFOLIO_TABLES + CHALLENGE_TABLES + [VALUATION_TABLE], 'eight existing deny policies plus portfolio, challenge and valuation'))
        sql(valuation_catalog_sql())
        sql(valuation_runtime_sql())
        sql(deny_policy_sql([VALUATION_TABLE]))
        assert sql("select count(*) from public.finance_account_valuations").strip() == '0', 'valuation fixtures left rows behind'
        after_v = schema()
        sql('set role postgres;\n' + VALUATION.read_text(), 'finance_account_valuations already exists')
        assert schema() == after_v
        valuation_rollback = 'set role postgres;\n' + (HERE / 'valuation/rollback-202612200001.sql').read_text()
        sql(valuation_rollback)
        assert schema() == before_v and fingerprint() == before_v_data
        sql('set role postgres;\n' + VALUATION.read_text())  # applying again after the rollback works
        assert schema() == after_v
        # Limit order migration 202612210001 (prepared, never applied to production). Its behaviour and concurrency are
        # rehearsed in test-orders.py; here: atomic apply on the production-shaped schema, RLS/deny, and exact rollback.
        before_o, before_o_data = schema(), fingerprint()
        failure = re.sub(r'\ncommit;\s*$', '\nselect 1/0;\ncommit;\n', ORDERS.read_text())
        sql('set role postgres;\n' + failure, 'division by zero')
        assert schema() == before_o and fingerprint() == before_o_data
        sql('set role postgres;\n' + ORDERS.read_text())
        assert [x for x in fingerprint().splitlines() if 'finance_orders' not in x] == before_o_data.splitlines()
        sql(deny_result_sql(DENY_TABLES + PORTFOLIO_TABLES + CHALLENGE_TABLES + [VALUATION_TABLE, 'finance_orders'], 'earlier deny policies plus orders'))
        sql(deny_policy_sql(['finance_orders']))
        sql(check("(select array_agg(a.privilege_type::text order by a.privilege_type) from aclexplode((select relacl from pg_class where oid='public.finance_orders'::regclass)) a"
                  " where a.grantee='service_role'::regrole)=array['INSERT','SELECT','UPDATE']", 'finance_orders service_role least privilege (no delete)'))
        sql(check("(select bool_and(not prosecdef and proconfig=array['search_path=\"\"']) from pg_proc where pronamespace='public'::regnamespace and (proname like 'finance_order%'))", 'order functions invoker, empty search_path'))
        sql(check("not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.pronamespace='public'::regnamespace and p.proname like 'finance_order%' and a.grantee in (0, 'anon'::regrole, 'authenticated'::regrole))", 'order functions closed to clients'))
        after_o = schema()
        sql('set role postgres;\n' + ORDERS.read_text(), 'finance_orders already exists')
        assert schema() == after_o
        # Paper auto-trading migration 202612220001 (prepared, never applied to production): four new tables and finance_auto_* functions,
        # nothing existing touched. Behaviour is rehearsed in vps-api/autotrade.test.mjs; here: atomic apply, RLS/deny, least privilege, exact rollback.
        before_a_data = fingerprint()
        failure = re.sub(r'\ncommit;\s*$', '\nselect 1/0;\ncommit;\n', AUTO.read_text())
        sql('set role postgres;\n' + failure, 'division by zero')
        assert schema() == after_o and fingerprint() == before_a_data
        sql('set role postgres;\n' + AUTO.read_text())
        assert [x for x in fingerprint().splitlines() if 'finance_auto' not in x] == before_a_data.splitlines()
        sql(deny_result_sql(DENY_TABLES + PORTFOLIO_TABLES + CHALLENGE_TABLES + [VALUATION_TABLE, 'finance_orders'] + AUTO_TABLES, 'earlier deny policies plus orders and auto-trading'))
        sql(deny_policy_sql(AUTO_TABLES))
        sql(check("(select array_agg(a.privilege_type::text order by a.privilege_type) from aclexplode((select relacl from pg_class where oid='public.finance_auto_accounts'::regclass)) a"
                  " where a.grantee='service_role'::regrole)=array['INSERT','SELECT','UPDATE']", 'finance_auto_accounts service_role least privilege (no delete)'))
        sql(check("(select array_agg(a.privilege_type::text order by a.privilege_type) from aclexplode((select relacl from pg_class where oid='public.finance_auto_valuations'::regclass)) a"
                  " where a.grantee='service_role'::regrole)=array['INSERT','SELECT']", 'finance_auto_valuations service_role insert and select only'))
        sql(check("(select bool_and(not prosecdef and proconfig=array['search_path=\"\"']) from pg_proc where pronamespace='public'::regnamespace and proname like 'finance_auto%')", 'auto-trading functions invoker, empty search_path'))
        sql(check("not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.pronamespace='public'::regnamespace and p.proname like 'finance_auto%' and a.grantee in (0, 'anon'::regrole, 'authenticated'::regrole))", 'auto-trading functions closed to clients'))
        after_a = schema()
        sql('set role postgres;\n' + AUTO.read_text(), 'finance_auto_accounts already exists')
        assert schema() == after_a
        sql('set role postgres;\n' + (HERE / 'autotrade/rollback-202612220001.sql').read_text())
        assert schema() == after_o and fingerprint() == before_a_data
        summary['autoTradingMigrationSha256'] = hashlib.sha256(AUTO.read_bytes()).hexdigest()
        summary['autoTradingMigrationRlsGrantsDenyAtomicRollback'] = 'PASS'
        sql('set role postgres;\n' + (HERE / 'orders/rollback-202612210001.sql').read_text())
        assert schema() == before_o and fingerprint() == before_o_data
        summary['ordersMigrationSha256'] = hashlib.sha256(ORDERS.read_bytes()).hexdigest()
        summary['ordersMigrationRlsGrantsDenyAtomicRollback'] = 'PASS'
        sql(valuation_rollback)
        sql('set role postgres;\n' + (HERE / 'challenge/rollback-202612180001.sql').read_text())
        sql('set role postgres;\n' + (HERE / 'challenge/rollback-202612170001.sql').read_text())
        sql('set role postgres;\n' + (HERE / 'portfolio/rollback-202612160001.sql').read_text())
        assert schema() == before_j and fingerprint() == before_j_data and sql(acl) == before_j_acl
        summary['valuationMigrationSha256'] = hashlib.sha256(VALUATION.read_bytes()).hexdigest()
        summary['valuationMigrationRlsGrantsDenyOwnershipIdempotencyRollbackReapply'] = 'PASS'
        summary['status'] = 'PASS'
    finally:
        if started or (data / 'postmaster.pid').exists():
            run([str(pg / 'pg_ctl'), '-D', str(data), 'stop', '-m', 'fast'])
        summary['serverStopped'] = not (data / 'postmaster.pid').exists()
        (trial / 'result.json').write_text(json.dumps(summary, indent=2) + '\n')
        print(json.dumps(summary, indent=2), flush=True)


if __name__ == '__main__':
    main()
