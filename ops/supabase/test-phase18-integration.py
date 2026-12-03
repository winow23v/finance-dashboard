#!/usr/bin/env python3
"""Rehearse the actual Phase 18 and SEC migration files on new private local PG17 copies.

No remote connections, history DML, GUC grants or role-flag changes. Detailed
diagnostics and generated cutover-only rollback SQL remain in private /tmp.
"""
import argparse
import copy
from datetime import datetime, timezone
import hashlib
import importlib.util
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
spec = importlib.util.spec_from_file_location('sec', HERE / 'test-security.py')
sec = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sec)


def fixture(corp='99900001', symbol='999991', sid='b', day='2026-11-26'):
    p = copy.deepcopy(sec.financial_payload())
    p['instrument'].update(corp_code=corp, symbol=symbol)
    p['snapshot'].update(corp_code=corp, symbol=symbol, snapshot_id=sid * 64,
                         evaluation_date=day, calculated_at=day + 'T05:00:00Z')
    for r in p['reports']:
        r['corp_code'] = corp
    return p


def call(name, p):
    return 'public.' + name + '(' + sec.literal(json.dumps(p)) + '::jsonb)'


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--source-data', type=Path)
    ap.add_argument('--database')
    ap.add_argument('--admin')
    a = ap.parse_args()
    if os.geteuid() == 0 or (a.source_data and not (a.database and a.admin)):
        ap.error('Non-root user required; restored-copy mode requires --database and --admin')
    os.umask(0o077)
    trial = Path(tempfile.mkdtemp(prefix='finance-phase18-', dir='/tmp'))
    sock = trial / 'socket'
    sock.mkdir(mode=0o700)
    data = trial / 'data'
    pg = Path(subprocess.check_output(['pg_config', '--bindir'], text=True).strip())
    env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
    env.update(PGHOST=str(sock), PGPORT='55445', PGUSER=a.admin if a.source_data else 'sec_bootstrap',
               PGDATABASE=a.database if a.source_data else 'postgres', PGOPTIONS='-c timezone=UTC')
    result = dict(status='FAIL', scope='RESTORED_COPY_EXCLUDING_VAULT' if a.source_data else 'SYNTHETIC_NATIVE_PG',
                  testedAt=datetime.now(timezone.utc).isoformat(), productionWrites=0,
                  migrationHistoryWrites=0, roleFlagsChanged=False, parameterGrantsAdded=False,
                  phase18MigrationSha256=hashlib.sha256(sec.PHASE18.read_bytes()).hexdigest())
    print('PRIVATE_TRIAL=' + str(trial), flush=True)

    def command(argv, text=None, expect_state=None):
        r = subprocess.run(argv, input=text, text=True, env=env, capture_output=True, timeout=90)
        with (trial / 'private.log').open('a') as f:
            f.write(r.stdout + r.stderr)
        if expect_state:
            if r.returncode == 0 or not re.search(r'ERROR:\s+' + expect_state + ':', r.stderr):
                raise RuntimeError('Expected SQLSTATE missing: ' + expect_state)
        elif r.returncode:
            raise RuntimeError('Local check failed; see private.log')
        return r.stdout

    psql = [str(pg / 'psql'), '-XqAtw', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose']

    def sql(text, state=None):
        return command(psql, text, state)

    def schema():
        text = command([str(pg / 'pg_dump'), '-w', '--schema-only'])
        return '\n'.join(x for x in text.splitlines() if not x.startswith(('\\restrict', '\\unrestrict', '--')))

    def fingerprint(exclude_snapshots=False):
        exclusion = " and c.relname<>'finance_fundamental_snapshots'" if exclude_snapshots else ''
        return sql("""select format($fmt$select %L,count(*),encode(sha256(convert_to(coalesce(string_agg(encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex'),'' order by to_jsonb(t)::text collate "C"),''),'UTF8')),'hex') from %I.%I t;$fmt$,n.nspname||'.'||c.relname,n.nspname,c.relname)
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where c.relkind='r' and (n.nspname in ('auth','supabase_migrations') or (n.nspname='public' and c.relname like 'finance_%'))""" + exclusion + " order by n.nspname,c.relname;\n\\gexec\n")

    def roles():
        return sql("select oid,rolname,rolsuper,rolbypassrls,rolinherit,rolcreaterole,rolcreatedb from pg_roles order by oid; select member,roleid,inherit_option,set_option from pg_auth_members order by member,roleid; select * from pg_parameter_acl order by oid;")

    def apply(text, fail=False, state='22012'):
        if fail:
            text = re.sub(r'\ncommit;\s*$', '\nselect 1/0;\ncommit;\n', text)
        return sql('set role postgres;\n' + text, state if fail else None)

    def clone(name, template):
        command([str(pg / 'createdb'), '-w', '--owner=postgres', '--template=' + template, name])
        env['PGDATABASE'] = name

    def cutover_rollback():
        # Private preimage, valid ONLY before admitting any post-cutover writes.
        # No operational rows or generated rollback SQL enter Git.
        defs = sql("select pg_get_functiondef('public.finance_stage_fundamentals(jsonb)'::regprocedure)||';'; select pg_get_functiondef('public.finance_review_fundamentals(text,text,text)'::regprocedure)||';';")
        states = sql("select format('update public.finance_fundamental_snapshots set publication_state=%L,invalidated_at=%L,invalidation_reason=%L where snapshot_id=%L;',publication_state,invalidated_at,invalidation_reason,snapshot_id) from public.finance_fundamental_snapshots order by snapshot_id;")
        return """begin;
set local lock_timeout='2s';
lock table public.finance_issuers,public.finance_instruments,public.finance_annual_filings,public.finance_annual_accounts,public.finance_fundamental_snapshots in access exclusive mode nowait;
drop trigger finance_reconcile_filing_observation on public.finance_annual_filing_observations;
drop trigger finance_record_initial_filing_observation on public.finance_annual_filings;
drop function public.finance_reconcile_filing_observation();
drop function public.finance_record_initial_filing_observation();
drop function public.finance_store_annual_filing(jsonb);
drop function public.finance_store_reports(text,jsonb,date,timestamptz);
drop function public.finance_store_instrument(public.finance_instruments);
drop function public.finance_has_publication_successor(public.finance_fundamental_snapshots);
drop function public.finance_invalidate_evaluations(text);
drop function public.finance_has_newer_filing(text,jsonb,date);
drop table public.finance_annual_filing_observations;
""" + defs + states + '\nalter table public.finance_fundamental_snapshots drop column filing_invalidated;\ncommit;\n'

    def wait_lock(app_name):
        deadline = time.monotonic() + 5
        target = "l.locktype='advisory'" if 'duplicate' in app_name else "l.locktype='relation' and l.relation='public.finance_fundamental_snapshots'::regclass"
        while time.monotonic() < deadline:
            if sql("select exists(select 1 from pg_locks l join pg_stat_activity s on s.pid=l.pid where s.application_name=" + sec.literal(app_name) + " and l.granted and " + target + " and s.state='active');").strip() == 't':
                return
            time.sleep(.05)
        raise RuntimeError('Concurrent holder did not acquire lock')

    def background(text, name):
        stream = (trial / (name + '-private.log')).open('w')
        proc = subprocess.Popen(psql, stdin=subprocess.PIPE, stdout=stream, stderr=stream, env=env, text=True)
        proc.stdin.write(text)
        proc.stdin.close()
        return proc, stream

    phase18 = sec.PHASE18.read_text()
    legacy_probe = "create function public.phase18_legacy_parameter_probe() returns int language sql set finance.filing_reconciliation='synchronous' as $$ select 1 $$;"
    security = sec.SEC.read_text()
    started = False
    try:
        if a.source_data:
            source = a.source_data.resolve()
            if (source / 'postmaster.pid').exists() or (source / 'PG_VERSION').read_text().strip() != '17':
                raise RuntimeError('Use a stopped verified PG17 restore')
            shutil.copytree(source, data)
        else:
            command([str(pg / 'initdb'), '-D', str(data), '-U', 'sec_bootstrap', '--auth-local=trust', '--auth-host=reject', '--no-locale'])
        command([str(pg / 'pg_ctl'), '-D', str(data), '-l', str(trial / 'server-private.log'), '-o',
                 "-c listen_addresses='' -c unix_socket_directories='" + str(sock) + "' -p 55445 -c shared_buffers=64MB -c max_connections=10 -c max_parallel_workers=0 -c shared_preload_libraries=pg_stat_statements", 'start'])
        started = True
        if not a.source_data:
            sql((HERE / 'security-fixture.sql').read_text())
            for name in ['202611210001_finance_members.sql', '202611210002_finance_member_service_grants.sql',
                         '202611230001_finance_member_watchlist.sql', '202611280001_finance_storage.sql']:
                apply((sec.MIGRATIONS / name).read_text())
        source_db = env['PGDATABASE']
        original_data, original_roles = fingerprint(), roles()
        if a.source_data:
            # Validate the operator's read-only SQL on the restored copy too.
            preflight = HERE / 'phase18-readonly-preflight.sql'
            (trial / 'restored-preflight-private.txt').write_text(sql(preflight.read_text()))
        event_before = sql("select evtname,evtowner,evtenabled,evtfoid,evttags from pg_event_trigger where evtname='ensure_rls';")
        # Snapshot-level pre-cutover rows exercise initial backfill/invalidation.
        old = fixture('99900011', '999981', '1')
        newer = fixture('99900011', '999981', '2', '2026-11-28')
        seed = 'begin; set role service_role;\n'
        seed += 'select ' + call('finance_stage_fundamentals', old) + ';\n'
        seed += 'select ' + call('finance_stage_fundamentals', newer) + ';\n'
        seed += "select public.finance_review_fundamentals('" + '2' * 64 + "','publish',null);\nreset role; set role postgres;\n"
        seed += "insert into public.finance_annual_filings select corp_code,business_year,report_code,scope,receipt_id,'" + 'f' * 64 + "',source_version,'2026-11-27T05:00:00Z',fiscal_end,filed_at,provenance from public.finance_annual_filings where corp_code='99900011';\ncommit;"
        sql(seed)
        baseline, before_data = schema(), fingerprint()
        rollback = cutover_rollback()
        (trial / 'cutover-rollback-private.sql').write_text(rollback)
        command([str(pg / 'createdb'), '-w', '--owner=postgres', '--template=' + source_db, 'phase18_baseline'])
        # Exact original SQLSTATE, and persisted SET vs runtime SET distinction.
        probe = """set role postgres;
select jsonb_build_object('registered',(select count(*) from pg_settings where name='finance.filing_reconciliation'),
 'acl',(select jsonb_agg(to_jsonb(p)) from pg_parameter_acl p where parname='finance.filing_reconciliation'),
 'hasSet',has_parameter_privilege(current_user,'finance.filing_reconciliation','SET'),
 'currentSettingExecute',has_function_privilege(current_user,'pg_catalog.current_setting(text,boolean)','EXECUTE'),
 'setConfigExecute',has_function_privilege(current_user,'pg_catalog.set_config(text,text,boolean)','EXECUTE'));
"""
        (trial / 'parameter-catalog-private.json').write_text(sql(probe))
        sql('set role postgres;\n' + legacy_probe, '42501')
        assert schema() == baseline and fingerprint() == before_data
        for role in ['postgres', 'anon', 'authenticated', 'service_role']:
            sql('begin; set local role ' + role + "; set local finance.filing_reconciliation='synchronous';" +
                sec.check("current_setting('finance.filing_reconciliation')='synchronous'", 'runtime placeholder SET') + 'rollback;')
        result['legacyParameterDefinitionRegression'] = 'PASS_EXPECTED_42501'
        result['runtimeSetIsCallerControlled'] = 'PASS'
        apply(phase18, fail=True)
        assert schema() == baseline and fingerprint() == before_data
        result['migrationAtomicFailureRollback'] = 'PASS'

        # Standard order: first four -> Phase 18 -> SEC.
        apply(phase18)
        filing_closed = ''.join(sec.check("not has_function_privilege('" + role + "','public.finance_store_annual_filing(jsonb)','EXECUTE')", 'filing RPC closed at COMMIT')
                                for role in ['anon', 'authenticated', 'service_role'])
        sql(filing_closed)
        sql(sec.check("(select publication_state='staged' from public.finance_fundamental_snapshots where snapshot_id='" + '1' * 64 + "')", 'historical as-of preserved') +
            sec.check("(select publication_state='invalidated' and filing_invalidated from public.finance_fundamental_snapshots where snapshot_id='" + '2' * 64 + "')", 'stale preexisting publication reconciled'))
        apply(security)
        sql(sec.check("(select 'security_invoker=true'=any(reloptions) from pg_class where oid='public.finance_published_fundamentals'::regclass)", 'actual SEC view is invoker'))
        assert sql("select evtname,evtowner,evtenabled,evtfoid,evttags from pg_event_trigger where evtname='ensure_rls';") == event_before
        integrated = schema()
        after_data = fingerprint()
        after_sources = fingerprint(exclude_snapshots=True)
        snapshot_content_sql = "select to_jsonb(s)-'invalidated_at' from public.finance_fundamental_snapshots s order by snapshot_id;"
        after_snapshot_content = sql(snapshot_content_sql)
        sql(sec.runtime_sql())
        assert schema() == integrated and fingerprint() == after_data
        assert roles() == original_roles
        result['standardOrderAndRuntime'] = 'PASS'
        result['actualMigrationNo42501'] = 'PASS'
        result['originalRoleFlagsMembershipsAndParameterAcl'] = 'PASS'
        sql(sec.check("""(with recursive deps(oid,path) as (
 select 'public.finance_published_fundamentals'::regclass::oid,array['public.finance_published_fundamentals'::regclass::oid]
 union all select d.refobjid,p.path||d.refobjid from deps p join pg_rewrite w on w.ev_class=p.oid
 join pg_depend d on d.classid='pg_rewrite'::regclass and d.objid=w.oid and d.refclassid='pg_class'::regclass
 where not d.refobjid=any(p.path)) select not exists(select 1 from deps where oid in ('auth.users'::regclass,'public.finance_members'::regclass)))""", 'no direct or nested identity view dependency') +
            sec.check("not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosrc like '%finance_published_fundamentals%')", 'no server RPC view consumer'))
        result['noDirectOrNestedAuthViewExposure'] = 'PASS'
        for role in ['anon', 'authenticated', 'service_role']:
            for privilege in ['SELECT', 'INSERT', 'UPDATE', 'DELETE']:
                sql(sec.check("not has_table_privilege('" + role + "','public.finance_annual_filing_observations','" + privilege + "')", 'private observation ACL'))
        sql(filing_closed)                                         # SEC leaves the new RPC closed
        for signature in ['finance_invalidate_evaluations(text)', 'finance_store_reports(text,jsonb,date,timestamptz)',
                          'finance_store_instrument(public.finance_instruments)', 'finance_reconcile_filing_observation()',
                          'finance_record_initial_filing_observation()', 'finance_has_newer_filing(text,jsonb,date)']:
            for role in ['anon', 'authenticated', 'service_role']:
                sql(sec.check("not has_function_privilege('" + role + "','public." + signature + "','EXECUTE')", 'private helper ACL'))
        result['newTableAndFunctionLeastPrivilege'] = 'PASS'
        # The removed GUC must be absent from definitions and trigger conditions.
        sql(sec.check("not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (coalesce(p.proconfig::text,'') like '%filing_reconciliation%' or p.prosrc like '%filing_reconciliation%'))", 'no custom GUC dependency') +
            sec.check("(select tgqual is null and tgdeferrable and tginitdeferred from pg_trigger where tgname='finance_reconcile_filing_observation')", 'unconditional deferred integrity check'))
        # Every session setting still triggers reconciliation at transaction end.
        p = fixture('99900021', '999971', '3')
        sql('set role service_role; select ' + call('finance_stage_fundamentals', p) + "; select public.finance_review_fundamentals('" + '3' * 64 + "','publish',null);")
        for index, setting in enumerate(['synchronous', 'anything', '']):
            # Fresh snapshot/digest per attempt, all changes rolled back.
            tx = "begin; set local role postgres; set local finance.filing_reconciliation=" + sec.literal(setting) + ';\n'
            tx += "insert into public.finance_annual_filings select corp_code,business_year,report_code,scope,receipt_id,'" + str(index + 4) * 64 + "',source_version,'2026-11-26T06:00:00Z',fiscal_end,filed_at,provenance from public.finance_annual_filings where corp_code='99900021' and source_hash='" + 'a' * 64 + "';\nset constraints all immediate;\n"
            tx += sec.check("(select publication_state='invalidated' from public.finance_fundamental_snapshots where snapshot_id='" + '3' * 64 + "')", 'caller GUC cannot bypass reconciliation') + 'rollback;'
            sql(tx)
        result['callerGucCannotSuppressIntegrity'] = 'PASS'
        # Single-filing ingestion, precision and duplicate safety, real sessions.
        # TEST ONLY, private socket cluster: migrations leave the filing RPC closed; a test writer must be granted explicitly.
        sql('set role service_role; select ' + call('finance_store_annual_filing', {}) + ';', '42501')
        sql('set role postgres; grant execute on function public.finance_store_annual_filing(jsonb) to service_role;')
        p = fixture('99900031', '999961', '4')
        filing = dict(mode='observed', instrument=p['instrument'], report=p['reports'][0])
        first = call('finance_store_annual_filing', filing)
        proc, log = background("set application_name='phase18-duplicate-holder'; begin; set local role service_role; select pg_advisory_xact_lock(hashtextextended('99900031',0)); select " + first + '; select pg_sleep(2); commit;', 'duplicate-holder')
        wait_lock('phase18-duplicate-holder')
        sql("set role service_role; set lock_timeout='250ms'; select " + first + ';', '55P03')
        independent = fixture('99900032', '999962', '7')
        independent_filing = dict(mode='observed', instrument=independent['instrument'], report=independent['reports'][0])
        sql("set role service_role; set lock_timeout='250ms'; select " + call('finance_store_annual_filing', independent_filing) + ';')
        assert proc.poll() is None
        duplicate = sql('set role service_role; select ' + first + ';')
        assert 'unchanged' in duplicate
        assert proc.wait(timeout=10) == 0
        log.close()
        sql(sec.check("(select count(*)=1 from public.finance_annual_filings where corp_code='99900031')", 'concurrent duplicate filing') +
            sec.check("(select count(*)=1 from public.finance_annual_accounts where corp_code='99900031')", 'concurrent duplicate account') +
            sec.check("(select count(*)=1 from public.finance_annual_filing_observations where corp_code='99900031')", 'concurrent duplicate observation') +
            sec.check("not exists(select 1 from public.finance_fundamental_snapshots where corp_code='99900031')", 'filing-only no snapshot'))
        result['concurrentDuplicateAndRpcLockConflict'] = 'PASS'
        result['differentIssuersDoNotShareAdvisoryLock'] = 'PASS'
        newer = copy.deepcopy(p)
        newer['snapshot'].update(snapshot_id='6' * 64, evaluation_date='2026-11-28', calculated_at='2026-11-28T05:00:00Z')
        sql('set role service_role; select ' + call('finance_stage_fundamentals', p) +
            "; select public.finance_review_fundamentals('" + '4' * 64 + "','publish',null); select " + call('finance_stage_fundamentals', newer) +
            "; select public.finance_review_fundamentals('" + '6' * 64 + "','publish',null);")
        amendment = copy.deepcopy(filing)
        amendment['report'].update(receipt_id='20261127000003', filed_at='2026-11-27',
                                   collected_at='2026-11-27T05:00:00Z', source_hash='d' * 64)
        sql('set role service_role; select ' + call('finance_store_annual_filing', amendment) + ';')
        assert 'unchanged' in sql('set role service_role; select ' + call('finance_store_annual_filing', amendment) + ';')
        sql(sec.check("(select publication_state='superseded' and per=10 and pbr=2 and roe=20 from public.finance_fundamental_snapshots where snapshot_id='" + '4' * 64 + "')", 'historical metrics survive later amendment') +
            sec.check("(select publication_state='invalidated' and filing_invalidated from public.finance_fundamental_snapshots where snapshot_id='" + '6' * 64 + "')", 'current evaluation invalidates on amendment'))
        result['amendmentDedupeAndHistoricalMetrics'] = 'PASS'
        bad = copy.deepcopy(filing)
        bad['report'].update(receipt_id='20261127000002', filed_at='2026-11-27', source_hash='e' * 64)
        bad['report']['accounts'] *= 2
        state_before = fingerprint()
        sql('set role service_role; select ' + call('finance_store_annual_filing', bad) + ';', '23505')
        assert fingerprint() == state_before
        result['rpcFailureAtomicRollback'] = 'PASS'
        # Explicit SQL rollback at cutover, with no admitted post-migration writes.
        clone('phase18_rollback', 'phase18_baseline')
        apply(phase18)
        apply(security)
        apply(rollback)
        secured_baseline = schema()
        assert fingerprint() == before_data
        apply((HERE / 'security-rollback.sql').read_text())
        assert schema() == baseline and fingerprint() == before_data
        result['explicitCutoverSqlRollbackDataAndAcl'] = 'PASS'
        # A separate baseline recovery proves the secure boundary can be retained.
        clone('phase18_secure_recovery', 'phase18_baseline')
        apply(security)
        assert schema() == secured_baseline and fingerprint() == before_data
        result['rollbackCanRetainSecBoundary'] = 'PASS'

        # Emergency order: SEC -> failing legacy parameter probe -> actual Phase 18.
        secured_before = schema()
        sql('set role postgres;\n' + legacy_probe, '42501')
        assert schema() == secured_before and fingerprint() == before_data
        apply(phase18, fail=True)
        assert schema() == secured_before and fingerprint() == before_data
        apply(phase18)
        assert schema() == integrated and fingerprint(exclude_snapshots=True) == after_sources
        # Each migration records its own wall-clock invalidation timestamp.
        assert sql(snapshot_content_sql) == after_snapshot_content
        emergency_data = fingerprint()
        sql(sec.runtime_sql())
        assert fingerprint() == emergency_data
        result['secFirstAndPhase18FailuresPreserveSecurity'] = 'PASS'
        result['bothOrdersSameSchemaAclAndData'] = 'PASS'

        clone('phase18_lock_trial', 'phase18_baseline')
        proc, log = background("set application_name='phase18-cutover-holder'; begin; lock table public.finance_fundamental_snapshots in access share mode; select pg_sleep(2); rollback;", 'cutover-holder')
        wait_lock('phase18-cutover-holder')
        sql('set role postgres;\n' + phase18, '55P03')
        assert schema() == baseline and fingerprint() == before_data
        assert proc.wait(timeout=10) == 0
        log.close()
        result['cutoverNowaitLockFailureRollback'] = 'PASS'
        assert roles() == original_roles
        result['migrationHistoryPlanning'] = 'UNVERIFIED_LIVE_HISTORY_NO_HISTORY_DML'
        result['status'] = 'PASS'
    finally:
        if started or (data / 'postmaster.pid').exists():
            command([str(pg / 'pg_ctl'), '-D', str(data), 'stop', '-m', 'fast'])
        result['serverStopped'] = not (data / 'postmaster.pid').exists()
        (trial / 'result-private.json').write_text(json.dumps(result, indent=2) + '\n')
        print(json.dumps(result, indent=2), flush=True)


if __name__ == '__main__':
    main()
