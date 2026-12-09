#!/usr/bin/env python3
"""Operator rehearsal: run the REAL cutover scripts with the REAL Supabase CLI 3.5.0 against private copies of a restored cluster.

Every scenario starts from a fresh copy of a STOPPED restore, listens on a private Unix socket only and removes the copy afterwards.
Run it without any external route, with the CLI already in the npm cache (nothing is downloaded):

  PYTHONDONTWRITEBYTECODE=1 unshare --user --map-current-user --net python3 ops/supabase/rehearse-cutover.py \
      --source-data DIR --database NAME --admin ROLE [--main-migration FILE] [--out FILE] [--only NAME]

Prints scenario names, exit codes, counts, history versions and ACL booleans only; no row contents. Not run by CI (needs a restore).
"""
import argparse, hashlib, json, os, shutil, signal, subprocess, sys, tempfile, time
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
CUT = HERE / 'phase19-cutover'
MIGRATIONS = HERE.parents[1] / 'supabase/migrations'
NAMES = ['202611210001_finance_members.sql', '202611210002_finance_member_service_grants.sql', '202611230001_finance_member_watchlist.sql',
         '202611280001_finance_storage.sql', '202611300001_finance_filing_only.sql', '202612020001_finance_security_boundary.sql']
BASE = ','.join(n.split('_')[0] for n in NAMES[:4])
P18, SEC = '202611300001', '202612020001'
SEC_FILE = NAMES[5]
PG = Path('/usr/lib/postgresql/17/bin')
PORT = 55448
RPC = 'public.finance_store_annual_filing(jsonb)'


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class Trial:
    def __init__(self, args, name, result):
        self.args, self.name, self.result = args, name, result
        self.holders = []

    def __enter__(self):
        self.dir = Path(tempfile.mkdtemp(prefix='fr-', dir='/tmp'))
        self.sock = self.dir / 's'; self.sock.mkdir()
        self.data = self.dir / 'data'
        shutil.copytree(self.args.source_data, self.data)
        self.env = {'PATH': '%s:%s:/usr/bin:/bin' % (PG, Path(shutil.which('npx')).parent), 'LANG': 'C.UTF-8',
                    'npm_config_cache': str(Path.home() / '.npm'), 'npm_config_offline': 'true', 'npm_config_update_notifier': 'false'}
        self.admin_env = dict(self.env, PGHOST=str(self.sock), PGPORT=str(PORT), PGUSER=self.args.admin)
        self.pg_ctl('-l', str(self.dir / 'server.log'), '-o',
                    "-c listen_addresses='' -c unix_socket_directories='%s' -p %d -c shared_preload_libraries=pg_stat_statements" % (self.sock, PORT),
                    '-w', 'start')
        self.sql('alter database postgres rename to postgres_unused', db='template1')
        self.sql('alter database "%s" rename to postgres' % self.args.database, db='template1')
        self.url = 'postgresql://postgres@localhost:%d/postgres?host=%s&sslmode=disable' % (PORT, self.sock)
        self.target = 'postgres@%s:%d/postgres' % (self.sock, PORT)
        for wd, count in (('wd18', 5), ('wdfull', 6)):
            self.workdir(wd, count)
        self.home = self.new_home('home')
        return self

    def __exit__(self, *exc):
        for h in self.holders:
            if h.poll() is None:
                h.kill()
        self.pg_ctl('-m', 'immediate', 'stop')
        shutil.rmtree(self.dir)

    def pg_ctl(self, *a):
        subprocess.run([str(PG / 'pg_ctl'), '-D', str(self.data), *a], check=True, capture_output=True, env=self.env, timeout=120)

    def workdir(self, name, count, override=None):
        mig = self.dir / name / 'supabase/migrations'
        mig.mkdir(parents=True)
        for n in NAMES[:count]:
            shutil.copy(override if override and n == NAMES[4] else MIGRATIONS / n, mig / n)
        return self.dir / name

    def new_home(self, name):
        home = self.dir / name
        home.mkdir()
        return home

    def sql(self, text, db='postgres', ok=True):
        r = subprocess.run([str(PG / 'psql'), '-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', text], text=True, capture_output=True,
                           env=self.admin_env, timeout=60)
        if ok and r.returncode:
            raise RuntimeError('sql failed: ' + (r.stderr.splitlines() or [''])[0])
        return r.stdout.strip() if ok else (r.returncode, r.stderr)

    def script_env(self, home=None, **extra):
        return dict(self.env, HOME=str(home or self.home), FIN_URL=self.url, WD_P18=str(self.dir / 'wd18'), WD_FULL=str(self.dir / 'wdfull'),
                    FIN_LOCK_WAIT='5', FIN_SESSION_WAIT='5', FIN_KILL_WAIT='3', **extra)

    def popen(self, script, *a, home=None):
        return subprocess.Popen([str(CUT / script), *a], env=self.script_env(home), text=True, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, start_new_session=True)

    def finish(self, label, proc):
        out = proc.communicate(timeout=240)[0]
        with open(self.args.log, 'a') as f:
            f.write('\n===== %s / %s -> exit %s\n%s' % (self.name, label, proc.returncode, out))
        self.result['steps'].append({'step': label, 'exit': proc.returncode})
        return proc.returncode, out

    def run(self, label, script, *a, apply=False, home=None):
        extra = ['--apply', '--confirm-target', self.target] if apply else []
        return self.finish(label, self.popen(script, *a, *extra, home=home))

    def cli(self, workdir, *flags):
        r = subprocess.run(['npx', '--yes', 'supabase@3.5.0', 'db', 'push', '--remote=' + self.url, '--skip-vault', '--workdir', str(workdir),
                            *flags], env=dict(self.env, HOME=str(self.home), DO_NOT_TRACK='1'), text=True, capture_output=True, timeout=180)
        with open(self.args.log, 'a') as f:
            f.write('\n===== %s / direct CLI %s -> exit %s\n%s%s' % (self.name, ' '.join(flags), r.returncode, r.stdout, r.stderr))
        return r

    # observations
    def history(self):
        return self.sql("select string_agg(version,',' order by version) from supabase_migrations.schema_migrations")

    def rpc_acl(self):
        """None if the function does not exist, else effective EXECUTE per API role plus any PUBLIC entry."""
        if self.sql("select to_regprocedure('%s') is not null" % RPC) != 't':
            return None
        row = self.sql("select " + ','.join("has_function_privilege('%s','%s','execute')::int" % (r, RPC)
                                            for r in ('anon', 'authenticated', 'service_role'))
                       + ",(select count(*) from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a"
                         " where p.oid='%s'::regprocedure and a.grantee=0)" % RPC).split('|')
        return dict(zip(('anon', 'authenticated', 'service_role', 'public'), (v != '0' for v in row)))

    def write_gate(self):
        return self.sql("select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in "
                        "('finance_stage_fundamentals','finance_review_fundamentals') and has_function_privilege('service_role',oid,'execute')")

    def counts(self):
        tables = ('finance_annual_filings', 'finance_fundamental_snapshots', 'finance_instruments', 'finance_issuers', 'finance_annual_accounts')
        return self.sql('select ' + ','.join('(select count(*) from public.%s)' % t for t in tables))

    def schema_marks(self):
        return self.sql("select (to_regclass('public.finance_annual_filing_observations') is not null)::int||'|'||"
                        "coalesce((select ('security_invoker=true'=any(reloptions))::int from pg_class where oid='public.finance_published_fundamentals'::regclass),0)")

    # failure injection
    def hold(self, statement):
        h = subprocess.Popen([str(PG / 'psql'), '-XqAt', '-d', 'postgres'], stdin=subprocess.PIPE, text=True, env=self.admin_env,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        h.stdin.write('begin; %s;\n' % statement); h.stdin.flush()
        self.holders.append(h)
        self.until(lambda: self.sql("select count(*) from pg_stat_activity where usename=current_user and state='idle in transaction'") != '0')
        return h

    def release(self, h):
        h.stdin.write('rollback;\n'); h.stdin.close(); h.wait(timeout=30)

    def until(self, cond, timeout=90):
        end = time.time() + timeout
        while time.time() < end:
            if cond():
                return
            time.sleep(0.25)
        raise RuntimeError('condition not reached')

    def wait_blocked(self):
        self.until(lambda: self.sql("select count(*) from pg_stat_activity where usename='postgres' and wait_event_type='Lock'") != '0')

    def terminate_blocked(self):
        self.sql("select pg_terminate_backend(pid) from pg_stat_activity where usename='postgres' and wait_event_type='Lock'")

    def check(self, label, condition, observed=None):
        self.result['checks'].append({'check': label, 'result': 'PASS' if condition else 'FAIL', **({} if observed is None else {'observed': observed})})

    def revoke(self, label):
        """Recovery WITH the separate revoke approval."""
        return self.run(label, 'recover-phase18-rpc.sh', '--revoke-exposed', '--confirm-revoke', '%s@%s' % (RPC, self.target), apply=True)

    def verify_records(self):
        return len(list((self.home / '.finance-phase19-state').glob('*.verify-failed')))

    # shared steps
    def close_gate_and_check(self):
        code, out = self.run('preimage', 'approval-a-preimage.sh')
        self.check('preimage matches the verified original ACLs', code == 0, code)
        pdir = [l.split('=', 1)[1] for l in out.splitlines() if l.startswith('PREIMAGE_DIRECTORY=')]
        code, _ = self.run('close gate', 'approval-a-close-gate.sh', '--preimage', pdir[0] if pdir else '/nonexistent', apply=True)
        self.check('write gate closed', code == 0 and self.write_gate() == '0', code)


CLOSED = {'anon': False, 'authenticated': False, 'service_role': False, 'public': False}
HISTORY_LOCK = 'lock table supabase_migrations.schema_migrations in share row exclusive mode'


def standard(t):
    before = t.counts()
    t.check('starting history is exactly the first four', t.history() == BASE, t.history())
    t.close_gate_and_check()
    code, _ = t.run('stage-a dry run', 'stage-a-phase18.sh')
    t.check('stage A dry run changes nothing', code == 0 and t.history() == BASE and t.rpc_acl() is None, code)
    code, out = t.run('stage-a apply', 'stage-a-phase18.sh', apply=True)
    t.check('stage A applies Phase 18', code == 0 and t.history() == BASE + ',' + P18, code)
    t.check('stage A post-verification passes on the restored data', 'VERIFY_PHASE18|PASS' in out and 'verify=PASS' in out and not t.verify_records())
    t.check('new RPC closed after stage A', t.rpc_acl() == CLOSED, t.rpc_acl())
    code, _ = t.run('stage-a again', 'stage-a-phase18.sh', apply=True)
    t.check('stage A re-run refused', code == 2, code)
    code, _ = t.run('recover status', 'recover-phase18-rpc.sh')
    t.check('recovery status after stage A: nothing exposed', code == 0, code)
    code, _ = t.run('open-after-phase18 before SEC', 'gate-ctl.sh', 'open-after-phase18', apply=True)
    t.check('Approval D refused before SEC', code != 0 and t.write_gate() == '0' and t.rpc_acl() == CLOSED, code)
    code, out = t.run('stage-b apply', 'stage-b-sec.sh', '--p18-verified', apply=True)
    t.check('stage B applies SEC', code == 0 and t.history() == ','.join([BASE, P18, SEC]) and t.schema_marks() == '1|1', code)
    t.check('stage B post-verification passes on the restored data', 'VERIFY_SEC|PASS' in out and 'verify=PASS' in out and not t.verify_records())
    t.check('new RPC still closed after SEC', t.rpc_acl() == CLOSED and t.write_gate() == '0', t.rpc_acl())
    code, _ = t.run('stage-b again', 'stage-b-sec.sh', '--p18-verified', apply=True)
    t.check('stage B re-run refused', code == 2, code)
    code, _ = t.run('approval D', 'gate-ctl.sh', 'open-after-phase18', apply=True)
    t.check('Approval D grants service_role only', code == 0 and t.write_gate() == '2'
            and t.rpc_acl() == dict(CLOSED, service_role=True), t.rpc_acl())
    code, _ = t.run('recover apply after SEC', 'recover-phase18-rpc.sh', apply=True)
    t.check('post-SEC recovery refuses to write', code == 2 and t.rpc_acl() == dict(CLOSED, service_role=True), code)
    r = t.cli(t.dir / 'wdfull', '--dry-run', '--output-format', 'json')
    t.check('real CLI reports nothing pending', r.returncode == 0 and '"upToDate":true' in r.stdout.replace(' ', ''), r.returncode)
    t.check('row counts unchanged', t.counts() == before, before)


def failure_inside_phase18(t):
    t.close_gate_and_check()
    reader = t.hold('lock table public.finance_fundamental_snapshots in access share mode')
    code, _ = t.run('stage-a while a reader holds the snapshot table (NOWAIT)', 'stage-a-phase18.sh', apply=True)
    t.release(reader)
    t.check('lock conflict fails at once with nothing applied', code == 1 and t.history() == BASE and t.rpc_acl() is None and t.schema_marks() == '0|0', code)
    # block deep inside the file (CREATE OR REPLACE of an existing function), then drop the backend before its COMMIT
    ddl = t.hold('alter function public.finance_stage_fundamentals(jsonb) cost 101')
    p = t.popen('stage-a-phase18.sh', '--apply', '--confirm-target', t.target)
    t.wait_blocked()
    t.check('uncommitted objects are invisible to other sessions', t.rpc_acl() is None and t.schema_marks() == '0|0')
    t.terminate_blocked()
    t.release(ddl)
    code, _ = t.finish('stage-a, backend terminated before commit', p)
    t.check('stage A reports failure', code == 1, code)
    t.check('nothing applied', t.history() == BASE and t.rpc_acl() is None and t.schema_marks() == '0|0', t.history())
    t.check('write gate stays closed', t.write_gate() == '0')
    code, _ = t.run('stage-a retry', 'stage-a-phase18.sh', apply=True)
    t.check('clean retry succeeds with the RPC closed', code == 0 and t.history() == BASE + ',' + P18 and t.rpc_acl() == CLOSED, code)


def history_lost_after_phase18(t):
    t.close_gate_and_check()
    lock = t.hold(HISTORY_LOCK)
    p = t.popen('stage-a-phase18.sh', '--apply', '--confirm-target', t.target)
    t.wait_blocked()
    t.check('schema is committed while history is not yet written', t.rpc_acl() is not None and t.history() == BASE, t.history())
    t.check('new RPC is closed in that window', t.rpc_acl() == CLOSED, t.rpc_acl())
    t.terminate_blocked(); t.release(lock)
    code, _ = t.finish('stage-a, history write lost', p)
    t.check('stage A does not report success', code == 5, code)
    t.check('state is schema without history', t.history() == BASE and t.schema_marks() == '1|0' and t.rpc_acl() == CLOSED, t.history())
    for label, script, extra, want in (('stage-a again', 'stage-a-phase18.sh', [], 2), ('stage-b', 'stage-b-sec.sh', ['--p18-verified'], 2),
                                       ('approval D', 'gate-ctl.sh', ['open-after-phase18'], 2)):
        code, _ = t.run(label, script, *extra, apply=True)
        t.check(label + ' refused', code == want, code)
    code, _ = t.run('recover apply', 'recover-phase18-rpc.sh', apply=True)
    t.check('recovery reports inconsistent and writes nothing', code == 2 and t.history() == BASE and t.rpc_acl() == CLOSED, code)
    code, _ = t.run('stage-a from a machine without the record', 'stage-a-phase18.sh', apply=True, home=t.new_home('other'))
    t.check('re-apply without the record changes nothing', code != 0 and t.history() == BASE and t.rpc_acl() == CLOSED and t.write_gate() == '0', code)


def history_lost_after_sec(t):
    t.close_gate_and_check()
    code, _ = t.run('stage-a apply', 'stage-a-phase18.sh', apply=True)
    t.check('stage A applies Phase 18', code == 0, code)
    lock = t.hold(HISTORY_LOCK)
    p = t.popen('stage-b-sec.sh', '--p18-verified', '--apply', '--confirm-target', t.target)
    t.wait_blocked(); t.terminate_blocked(); t.release(lock)
    code, _ = t.finish('stage-b, history write lost', p)
    t.check('stage B reports failure', code == 1, code)
    t.check('state is SEC schema without SEC history', t.history() == BASE + ',' + P18 and t.schema_marks() == '1|1', t.history())
    code, _ = t.run('stage-b again', 'stage-b-sec.sh', '--p18-verified', apply=True)
    t.check('stage B re-run refused', code == 2, code)
    code, _ = t.run('approval D', 'gate-ctl.sh', 'open-after-phase18', apply=True)
    t.check('Approval D refused; writes stay closed', code != 0 and t.write_gate() == '0' and t.rpc_acl() == CLOSED, code)
    code, out = t.run('recover status', 'recover-phase18-rpc.sh')
    t.result['observed_recover_status_exit'] = code


def interrupt_before_history(t):
    t.close_gate_and_check()
    lock = t.hold(HISTORY_LOCK)
    p = t.popen('stage-a-phase18.sh', '--apply', '--confirm-target', t.target)
    t.wait_blocked()
    os.kill(p.pid, signal.SIGINT)
    code, _ = t.finish('stage-a, SIGINT while history write waits', p)
    t.check('interrupted run is not reported as clean', code in (3, 4, 5), code)
    orphan = t.sql("select count(*) from pg_stat_activity where usename='postgres' and wait_event_type='Lock'")
    t.result['server_backend_still_waiting_after_client_exit'] = orphan
    code, _ = t.run('open gate while unresolved', 'gate-ctl.sh', 'open-after-phase18', apply=True)
    t.check('gate reopening refused while unresolved', code == 2 and t.write_gate() == '0', code)
    t.release(lock)
    t.until(lambda: t.sql("select count(*) from pg_stat_activity where usename='postgres' and xact_start is not null") == '0')
    time.sleep(1)
    t.result['history_after_lock_release'] = t.history()
    t.check('new RPC stays closed whatever the history write did', t.rpc_acl() == CLOSED, t.rpc_acl())
    code, _ = t.run('recover apply', 'recover-phase18-rpc.sh', apply=True)
    want = 0 if t.history() == BASE + ',' + P18 else 2
    t.check('recovery matches the observed history', code == want, code)


def main_version_first(t):
    wd = t.workdir('wdmain', 5, override=t.args.main_migration)
    t.result['mainMigrationSha256'] = sha256(t.args.main_migration)
    t.close_gate_and_check()
    lock = t.hold(HISTORY_LOCK)
    push = subprocess.Popen(['npx', '--yes', 'supabase@3.5.0', 'db', 'push', '--remote=' + t.url, '--skip-vault', '--yes', '--workdir', str(wd)],
                            env=dict(t.env, HOME=str(t.home), DO_NOT_TRACK='1'), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    t.wait_blocked()
    t.check('EXPOSURE visible to other sessions at COMMIT, before history', t.rpc_acl() == dict(CLOSED, service_role=True) and t.history() == BASE, t.rpc_acl())
    rc, err = t.sql("begin; set local role service_role; select public.finance_store_annual_filing('{}'::jsonb); rollback", ok=False)
    t.check('service_role passes the EXECUTE check despite the closed write gate', 'permission denied for function' not in err,
            'reached function body' if 'permission denied' not in err else 'denied')
    t.release(lock)
    push.wait(timeout=120)
    t.check('CLI records the main version', push.returncode == 0 and t.history() == BASE + ',' + P18, push.returncode)
    r = t.cli(t.dir / 'wd18', '--dry-run', '--output-format', 'json')
    t.check('CLI never re-applies the pinned file once the version is recorded', '"upToDate":true' in r.stdout.replace(' ', ''), r.returncode)
    code, _ = t.run('stage-a', 'stage-a-phase18.sh', apply=True)
    t.check('stage A refuses', code == 2, code)
    code, _ = t.run('stage-b', 'stage-b-sec.sh', '--p18-verified', apply=True)
    t.check('stage B refuses while exposed', code == 2 and t.history() == BASE + ',' + P18, code)
    code, _ = t.run('recover status', 'recover-phase18-rpc.sh')
    t.check('status reports the exposure', code == 1, code)
    exposed = dict(CLOSED, service_role=True)
    code, out = t.run('recover apply without revoke approval', 'recover-phase18-rpc.sh', apply=True)
    t.check('recovery without revoke approval changes nothing', code == 3 and 'EXPOSED_NOT_REVOKED' in out and t.rpc_acl() == exposed
            and t.write_gate() == '0', code)
    code, _ = t.revoke('recover apply with revoke approval')
    t.check('approved revoke closes it and does not accept the run', code == 3 and t.rpc_acl() == CLOSED, code)
    code, _ = t.run('stage-b after revoke', 'stage-b-sec.sh', '--p18-verified', apply=True)
    t.check('stage B stays blocked by the recorded finding', code == 2, code)


def main_version_history_lost(t):
    wd = t.workdir('wdmain', 5, override=t.args.main_migration)
    t.close_gate_and_check()
    lock = t.hold(HISTORY_LOCK)
    push = subprocess.Popen(['npx', '--yes', 'supabase@3.5.0', 'db', 'push', '--remote=' + t.url, '--skip-vault', '--yes', '--workdir', str(wd)],
                            env=dict(t.env, HOME=str(t.home), DO_NOT_TRACK='1'), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    t.wait_blocked(); t.terminate_blocked(); t.release(lock)
    push.wait(timeout=120)
    exposed = dict(CLOSED, service_role=True)
    t.check('exposure remains with no history row', push.returncode != 0 and t.history() == BASE and t.rpc_acl() == exposed, t.rpc_acl())
    code, _ = t.run('recover apply', 'recover-phase18-rpc.sh', apply=True)
    t.check('recovery tool refuses and the exposure stays', code == 2 and t.rpc_acl() == exposed, code)
    code, out = t.revoke('recover apply with revoke approval')
    t.check('inconsistent state is not revoked even with approval', code == 2 and 'EMERGENCY' in out and t.rpc_acl() == exposed, code)
    env = dict(t.env, PGHOST=str(t.sock), PGPORT=str(PORT), PGUSER='postgres', PGDATABASE='postgres')
    r = subprocess.run([str(PG / 'psql'), '-X', '-v', 'ON_ERROR_STOP=1', '-v', 'sec_expected=0', '-f', str(CUT / 'gate-close-after-phase18-safe.sql')],
                       env=env, capture_output=True, text=True, timeout=60)
    t.check('manual revoke file as role postgres closes it', r.returncode == 0 and t.rpc_acl() == CLOSED and t.history() == BASE, r.returncode)


def while_history_waits(t, script, extra, statement):
    """Run a stage, and between its file COMMIT and the history write execute one statement as the admin role."""
    lock = t.hold(HISTORY_LOCK)
    p = t.popen(script, *extra, '--apply', '--confirm-target', t.target)
    t.wait_blocked()
    t.sql(statement)
    t.release(lock)
    return t.finish('%s, with an injected change' % script, p)


def refused_afterwards(t):
    history, acl, gate = t.history(), t.rpc_acl(), t.write_gate()
    codes = [t.run(label, script, *extra, apply=True)[0] for label, script, extra in (
        ('stage-a again', 'stage-a-phase18.sh', []), ('stage-b', 'stage-b-sec.sh', ['--p18-verified']),
        ('approval D', 'gate-ctl.sh', ['open-after-phase18']), ('open before phase18', 'gate-ctl.sh', ['open-before-phase18']))]
    t.check('every next step is refused and changes nothing', codes == [2, 2, 2, 2] and (t.history(), t.rpc_acl(), t.write_gate()) == (history, acl, gate), codes)


def unexpected_grant_during_stage_a(t):
    t.close_gate_and_check()
    code, out = while_history_waits(t, 'stage-a-phase18.sh', [], 'grant execute on function %s to service_role' % RPC)
    exposed = dict(CLOSED, service_role=True)
    t.check('stage A reports the exposure and does not revoke', code == 3 and 'NOTHING WAS REVOKED' in out and t.rpc_acl() == exposed, t.rpc_acl())
    t.check('write gate stays closed', t.write_gate() == '0')
    refused_afterwards(t)
    code, _ = t.run('recover apply without revoke approval', 'recover-phase18-rpc.sh', apply=True)
    t.check('recovery without revoke approval changes nothing', code == 3 and t.rpc_acl() == exposed, code)
    code, _ = t.revoke('recover apply with revoke approval')
    t.check('approved revoke closes only the new RPC; the run stays unaccepted', code == 3 and t.rpc_acl() == CLOSED and t.write_gate() == '0', code)
    refused_afterwards(t)


def verification_mismatch_phase18(t):
    t.close_gate_and_check()
    t.sql('alter event trigger ensure_rls disable')
    code, out = t.run('stage-a apply with ensure_rls disabled', 'stage-a-phase18.sh', apply=True)
    t.check('applied, verification failed, exit 6', code == 6 and t.history() == BASE + ',' + P18 and 'VERIFY MISMATCH: ensure-rls' in out, code)
    t.check('failure record kept; RPC and write gate closed', t.verify_records() == 1 and t.rpc_acl() == CLOSED and t.write_gate() == '0')
    t.sql('alter event trigger ensure_rls enable')
    refused_afterwards(t)                                    # fixing the cause does not clear the record


def verification_mismatch_sec(t):
    t.close_gate_and_check()
    code, _ = t.run('stage-a apply', 'stage-a-phase18.sh', apply=True)
    t.check('stage A applies Phase 18', code == 0, code)
    code, out = while_history_waits(t, 'stage-b-sec.sh', ['--p18-verified'], 'alter event trigger ensure_rls disable')
    t.check('applied, verification failed, exit 6', code == 6 and t.history() == ','.join([BASE, P18, SEC]) and 'VERIFY MISMATCH: ensure-rls' in out, code)
    t.check('failure record kept; RPC and write gate closed', t.verify_records() == 1 and t.rpc_acl() == CLOSED and t.write_gate() == '0')
    refused_afterwards(t)


DENY = '202612090001_finance_explicit_client_deny.sql'
SEC_INTACT = """select coalesce((select 'security_invoker=true'=any(c.reloptions) and 'security_barrier=true'=any(c.reloptions)
  and not exists (select 1 from unnest(array['anon','authenticated','service_role']) r(n) where has_table_privilege(r.n,c.oid,'select,insert,update,delete')
    or has_any_column_privilege(r.n,c.oid,'select') or has_function_privilege(r.n,'public.rls_auto_enable()','execute'))
  from pg_class c where c.oid='public.finance_published_fundamentals'::regclass),false)
  and exists (select 1 from pg_event_trigger where evtname='ensure_rls' and evtenabled<>'D')"""


def as_postgres(t, path):
    """Run a migration file by hand as the non-superuser postgres role, without a history row."""
    env = dict(t.env, PGHOST=str(t.sock), PGPORT=str(PORT), PGUSER='postgres', PGDATABASE='postgres')
    return subprocess.run([str(PG / 'psql'), '-X', '-v', 'ON_ERROR_STOP=1', '-f', str(path)], env=env, capture_output=True, text=True, timeout=60)


def public_schema(t):
    out = subprocess.run([str(PG / 'pg_dump'), '--schema-only', '-n', 'public', '-d', 'postgres'], env=t.admin_env, check=True,
                         capture_output=True, text=True, timeout=60).stdout
    return '\n'.join(l for l in out.splitlines() if not l.startswith(('--', '\\restrict', '\\unrestrict')))


def policies(t):
    return t.sql("select count(*)||'|'||count(*) filter (where polname='deny_direct_client_access' and not polpermissive)"
                 " from pg_policy p join pg_class c on c.oid=p.polrelid where c.relnamespace='public'::regnamespace and c.relname like 'finance_%'")


def sec_preapplied(t):
    five, six = BASE + ',' + P18, ','.join([BASE, P18, SEC])
    intact = lambda label: t.check('SEC boundary intact ' + label, t.sql(SEC_INTACT) == 't')
    before = t.counts()
    t.check('postgres is not a superuser', t.sql("select rolsuper from pg_roles where rolname='postgres'") == 'f')
    r = as_postgres(t, MIGRATIONS / SEC_FILE)
    t.check('SEC applied by hand, history still the first four', r.returncode == 0 and t.history() == BASE, r.returncode)
    intact('after the hand apply')
    r = as_postgres(t, MIGRATIONS / DENY)
    t.check('202612090001 before Phase 18 fails and creates nothing', r.returncode != 0 and 'Missing table' in r.stderr and policies(t) == '0|0', policies(t))
    t.close_gate_and_check()
    reader = t.hold('lock table public.finance_fundamental_snapshots in access share mode')
    code, _ = t.run('stage-a under a lock conflict', 'stage-a-phase18.sh', apply=True)
    t.release(reader)
    t.check('failed stage A applies nothing', code == 1 and t.history() == BASE and t.rpc_acl() is None, code)
    intact('after the failed stage A')
    code, out = t.run('stage-a apply', 'stage-a-phase18.sh', apply=True)
    t.check('stage A applies and verifies Phase 18', code == 0 and t.history() == five and 'VERIFY_PHASE18|PASS' in out and t.rpc_acl() == CLOSED, code)
    intact('after stage A')
    code, _ = t.run('approval D before stage B', 'gate-ctl.sh', 'open-after-phase18', apply=True)
    t.check('approval D refused while SEC is unrecorded', code != 0 and t.write_gate() == '0' and t.rpc_acl() == CLOSED, code)
    code, _ = t.run('stage-b without --sec-preapplied', 'stage-b-sec.sh', '--p18-verified', apply=True)
    t.check('stage B without the flag refused', code == 2 and t.history() == five, code)
    t.sql('grant select on public.finance_published_fundamentals to anon')
    code, _ = t.run('stage-b with a weakened boundary', 'stage-b-sec.sh', '--p18-verified', '--sec-preapplied', apply=True)
    t.check('stage B refuses a weakened boundary', code == 2 and t.history() == five, code)
    t.sql('revoke select on public.finance_published_fundamentals from anon')
    schema = public_schema(t)
    lock = t.hold(HISTORY_LOCK)
    p = t.popen('stage-b-sec.sh', '--p18-verified', '--sec-preapplied', '--apply', '--confirm-target', t.target)
    t.wait_blocked()
    intact('while the re-run is committed but unrecorded')
    t.terminate_blocked(); t.release(lock)
    code, _ = t.finish('stage-b, history write lost', p)
    t.check('lost history write is reported as failure', code == 1 and t.history() == five and t.write_gate() == '0', code)
    code, out = t.run('stage-b retry', 'stage-b-sec.sh', '--p18-verified', '--sec-preapplied', apply=True)
    t.check('stage B records SEC and verifies', code == 0 and t.history() == six and 'VERIFY_SEC|PASS' in out and not t.verify_records(), code)
    t.check('re-running SEC leaves the public schema and ACLs identical', public_schema(t) == schema)
    intact('after stage B')
    t.check('writes still closed after stage B', t.write_gate() == '0' and t.rpc_acl() == CLOSED)
    t.sql('grant execute on function %s to anon' % RPC)
    code, _ = t.run('approval D with an unexpected grant', 'gate-ctl.sh', 'open-after-phase18', apply=True)
    t.check('approval D refuses and opens nothing', code != 0 and t.write_gate() == '0', code)
    t.sql('revoke execute on function %s from anon' % RPC)
    code, _ = t.run('approval D', 'gate-ctl.sh', 'open-after-phase18', apply=True)
    opened = dict(CLOSED, service_role=True)
    t.check('approval D grants service_role only', code == 0 and t.write_gate() == '2' and t.rpc_acl() == opened, t.rpc_acl())
    intact('after approval D')

    wd = t.workdir('wddeny', 6)
    shutil.copy(MIGRATIONS / DENY, wd / 'supabase/migrations' / DENY)
    t.result['denyMigrationSha256'] = sha256(MIGRATIONS / DENY)
    r = t.cli(wd, '--dry-run', '--output-format', 'json')
    pending = [json.loads(l)['migrations'] for l in r.stdout.splitlines() if '"migrations"' in l]
    t.check('only 202612090001 is pending', pending == [[DENY]], pending)
    t.sql('create policy rehearsal_unexpected on public.finance_members using (false)')
    r = t.cli(wd, '--yes')
    t.check('unexpected policy aborts 202612090001 atomically', r.returncode != 0 and t.history() == six and policies(t) == '1|0', policies(t))
    t.sql('drop policy rehearsal_unexpected on public.finance_members')
    r = t.cli(wd, '--yes')
    t.check('202612090001 applied and recorded last', r.returncode == 0 and t.history() == six + ',' + DENY.split('_')[0], t.history())
    t.check('exactly eight restrictive deny policies', policies(t) == '8|8', policies(t))
    intact('after 202612090001')
    t.check('write ACLs unchanged by 202612090001', t.write_gate() == '2' and t.rpc_acl() == opened, t.rpc_acl())
    rc, _ = t.sql('begin; set local role service_role; select count(*) from public.finance_members; rollback', ok=False)
    t.check('server role still reads its table', rc == 0, rc)
    rc, err = t.sql('begin; set local role authenticated; select count(*) from public.finance_members; rollback', ok=False)
    t.check('client role is denied', rc != 0 and 'permission denied' in err, rc)
    code, out = t.run('reopen after 202612090001', 'gate-ctl.sh', 'open-after-phase18', apply=True)
    t.check('gate reopen refuses on the seventh history row and changes nothing', code != 0 and 'VERIFY MISMATCH: history' in out and t.rpc_acl() == opened, code)
    t.check('row counts unchanged', t.counts() == before, before)


SCENARIOS = (sec_preapplied, unexpected_grant_during_stage_a, verification_mismatch_phase18, verification_mismatch_sec, standard, failure_inside_phase18, history_lost_after_phase18, history_lost_after_sec, interrupt_before_history, main_version_first,
             main_version_history_lost)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--source-data', required=True)
    ap.add_argument('--database', required=True)
    ap.add_argument('--admin', required=True)
    ap.add_argument('--main-migration', help="origin/main's 202611300001 file; enables the main-first exposure scenario")
    ap.add_argument('--out')
    ap.add_argument('--only')
    args = ap.parse_args()
    os.umask(0o077)
    source = Path(args.source_data).resolve()
    if (source / 'postmaster.pid').exists():
        sys.exit('ABORT: the source cluster must be stopped')
    if Path('/proc/net/route').read_text().splitlines()[1:]:
        sys.exit('ABORT: an external route exists; run under unshare --net')
    args.source_data = source
    args.log = (args.out or tempfile.mkstemp(prefix='fr-', suffix='.json')[1]) + '.log'
    Path(args.log).write_text('')
    git = lambda *a: subprocess.run(['git', '-C', str(HERE), *a], capture_output=True, text=True).stdout.strip()
    report = {'gitHead': git('rev-parse', 'HEAD'), 'trackedFilesClean': git('status', '--porcelain', '--untracked-files=no') == '',
              'rehearsalScriptSha256': sha256(__file__),
              'testedAt': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'cli': 'supabase@3.5.0 (real, offline npm cache)',
              'migrationSha256': {n: sha256(MIGRATIONS / n) for n in NAMES},
              'cutoverManifestSha256': sha256(CUT / 'CUTOVER-SHA256SUMS'), 'productionWrites': 0, 'scenarios': {}}
    for scenario in SCENARIOS:
        name = scenario.__name__
        if (args.only and name != args.only) or (scenario.__name__.startswith('main_') and not args.main_migration):
            continue
        result = report['scenarios'][name] = {'steps': [], 'checks': []}
        try:
            with Trial(args, name, result) as trial:
                scenario(trial)
        except Exception as error:                       # a crashed scenario is a failure, never a silent skip
            result['checks'].append({'check': 'scenario completed', 'result': 'FAIL', 'observed': '%s: %s' % (type(error).__name__, str(error)[:200])})
        print(name, 'FAIL' if any(c['result'] == 'FAIL' for c in result['checks']) else 'PASS', flush=True)
    failed = [(s, c) for s, r in report['scenarios'].items() for c in r['checks'] if c['result'] == 'FAIL']
    report['result'] = 'FAIL' if failed or not report['scenarios'] else 'PASS'
    text = json.dumps(report, indent=1)
    if args.out:
        Path(args.out).write_text(text + '\n')
    for s, c in failed:
        print('FAIL', s, json.dumps(c))
    print('result', report['result'])
    sys.exit(0 if report['result'] == 'PASS' else 1)


if __name__ == '__main__':
    main()
