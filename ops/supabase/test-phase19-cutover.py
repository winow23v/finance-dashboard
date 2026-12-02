#!/usr/bin/env python3
"""Offline regression tests for the Phase 19 cutover tooling. No production connection, no credentials.

Offline guard tests use stub psql/npx clients that only record how they were called.
Database tests run the real scripts against a synthetic native PostgreSQL 17 cluster (Unix socket) with a stub
Supabase CLI that applies the real migrations through psql, so COMMIT/interruption semantics are real.
"""
import ctypes
import ctypes.util
import hashlib
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
CUT = HERE / 'phase19-cutover'
MIG = ROOT / 'supabase/migrations'
PG_BIN = Path(os.environ.get('PG_BIN') or subprocess.run(['pg_config', '--bindir'], capture_output=True, text=True).stdout.strip() or '/usr/lib/postgresql/17/bin')
PORT = 55611
POOLER = 'aws-1-ap-southeast-1.pooler.supabase.com'
REF = 'abcdefghijklmnopqrst'
GOOD_PROD = 'postgresql://postgres.%s@%s:5432/postgres?sslmode=require' % (REF, POOLER)
SECRET = 'S3cr3tPW-never-print'

NPX_STUB = r'''#!/usr/bin/env python3
import json, os, signal, subprocess, sys, tempfile, time
from pathlib import Path
a = sys.argv[1:]
log = os.environ.get('STUB_LOG')
if log:
    with open(log, 'a') as f: f.write('npx ' + ' '.join(a) + '\n')
get = lambda p: next((x.split('=', 1)[1] for x in a if x.startswith(p + '=')), None)
wd = Path(a[a.index('--workdir') + 1])
dry = '--dry-run' in a
def psql(*args, inp=None):
    return subprocess.run(['psql', '-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', *args], input=inp, text=True, capture_output=True)
r = psql('-c', 'select version from supabase_migrations.schema_migrations order by 1')
if r.returncode: print('{"_tag":"Error","error":{"code":"DbConnectError"}}'); sys.exit(1)
remote = r.stdout.split()
local = sorted(p.name for p in (wd / 'supabase/migrations').glob('*.sql'))
if any(v not in [n.split('_')[0] for n in local] for v in remote):
    print('{"_tag":"Error","error":{"code":"DbPushHistoryError"}}'); sys.exit(1)
pending = [n for n in local if n.split('_')[0] not in remote]
if dry:
    print('DRY RUN'); print(json.dumps({'upToDate': not pending, 'dryRun': True, 'migrations': pending})); sys.exit(0)
child = None
def term(*_):
    if child: child.terminate()
    sys.exit(143)
signal.signal(signal.SIGTERM, term); signal.signal(signal.SIGHUP, term); signal.signal(signal.SIGINT, term)
marks = Path(os.environ['STUB_MARKS']) if os.environ.get('STUB_MARKS') else None
for name in pending:
    print('Applying migration %s...' % name, flush=True)
    if os.environ.get('STUB_FAIL_BEFORE_COMMIT'):
        print('{"_tag":"Error","error":{"code":"DbPushApplyError"}}'); sys.exit(1)
    text = (wd / 'supabase/migrations' / name).read_text()
    sleep = os.environ.get('STUB_SLEEP_BEFORE_COMMIT')
    if sleep:
        i = text.rindex('commit;'); text = text[:i] + 'select pg_sleep(%s);\n' % sleep + text[i:]
    if marks: (marks / 'started').write_text('1')
    with tempfile.NamedTemporaryFile('w', suffix='.sql', delete=False) as f: f.write(text)
    child = subprocess.Popen(['psql', '-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', '-f', f.name], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    err = child.communicate()[1]; child = None
    if err and 'ERROR' in err:
        print('{"_tag":"Error","error":{"code":"DbPushApplyError","message":"%s"}}' % err.strip().splitlines()[0][:120]); sys.exit(1)
    r = psql('-c', "insert into supabase_migrations.schema_migrations(version,name) values ('%s','%s')" % tuple(name[:-4].split('_', 1)))
    if r.returncode: sys.exit(1)
    if marks: (marks / 'committed').write_text('1')
    after = os.environ.get('STUB_SLEEP_AFTER_COMMIT')
    if after: time.sleep(float(after))
print(json.dumps({'upToDate': False, 'dryRun': False, 'migrations': pending, 'message': 'Finished supabase db push.'}))
'''
PSQL_WRAP = r'''#!/usr/bin/env bash
case " $* " in *gate-close-after-phase18-safe.sql*)
  n=$(cat "$STUB_STATE/fails" 2>/dev/null || echo 0)
  if [ "$n" -lt "${STUB_REVOKE_FAILS:-0}" ]; then echo $((n+1)) >"$STUB_STATE/fails"; echo "injected failure" >&2; exit 1; fi;;
esac
exec "$REAL_PSQL" "$@"
'''
OFFLINE_PSQL = r'''#!/usr/bin/env bash
{ echo "psql $*"; env | grep '^PG' | sed -E 's/^(PGPASSWORD)=.*/\1=<set>/' | sort; } >>"$STUB_LOG"
exit 1
'''
OFFLINE_NPX = r'''#!/usr/bin/env bash
echo "npx $*" >>"$STUB_LOG"; exit 1
'''


def write_exec(path, text):
    path.write_text(text)
    path.chmod(0o700)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix='p19-', dir='/tmp'))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.home = self.tmp / 'home'
        self.home.mkdir()
        self.log = self.tmp / 'calls.log'
        self.log.write_text('')

    def run_script(self, name, args=(), env=None, cut=CUT, timeout=120, stubs=None):
        e = {'PATH': '%s:%s:/usr/bin:/bin' % (stubs or self.stubs, PG_BIN), 'HOME': str(self.home), 'STUB_LOG': str(self.log),
             'PGPASSWORD': SECRET}
        e.update(env or {})
        return subprocess.run([str(cut / name), *args], env=e, capture_output=True, text=True, timeout=timeout)

    def calls(self):
        return self.log.read_text()


class Offline(Base):
    """Guard behaviour with recording stub clients: invalid input must never reach a database client."""

    def setUp(self):
        super().setUp()
        self.stubs = self.tmp / 'stubs'
        self.stubs.mkdir()
        write_exec(self.stubs / 'psql', OFFLINE_PSQL)
        write_exec(self.stubs / 'npx', OFFLINE_NPX)
        self.sockdir = Path(tempfile.mkdtemp(prefix='pc', dir='/tmp'))
        self.addCleanup(shutil.rmtree, self.sockdir, True)
        self.iso = 'postgresql://postgres@localhost:%d/postgres?host=%s&sslmode=disable' % (PORT, self.sockdir)

    def guard(self, url, env=None, script='recover-phase18-rpc.sh', args=()):
        return self.run_script(script, args, env=dict(FIN_URL=url, **(env or {})))

    def assert_rejected(self, url, env=None):
        r = self.guard(url, env)
        self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
        self.assertTrue('connection URL rejected' in r.stdout or 'FIN_URL is not set' in r.stdout, r.stdout)
        self.assertEqual(self.calls(), '', 'a database client was invoked for a rejected URL')
        for text in (r.stdout, r.stderr, self.calls()):
            self.assertNotIn(SECRET, text)
            self.assertNotIn('S3cr3t', text)

    # FIX-01 -------------------------------------------------------------------------------------------------
    def test_connection_overrides_are_rejected(self):
        base = GOOD_PROD
        for extra in ('hostaddr=192.0.2.9', 'user=other', 'dbname=other', 'port=6543', 'host=evil.example', 'service=x',
                      'options=-csearch_path%3Dx', 'target_session_attrs=any', 'passfile=/tmp/x'):
            with self.subTest(extra=extra):
                self.assert_rejected(base + '&' + extra)

    def test_codex_reproduction_url_is_rejected(self):
        self.assert_rejected('postgresql://approved@approved.example:5432/approved?sslmode=require&hostaddr=192.0.2.9&user=other&dbname=other&port=6543')

    def test_non_supabase_or_unexpected_targets_are_rejected(self):
        for url in ('postgresql://postgres@db.example.com:5432/postgres?sslmode=require',
                    'postgresql://postgres@%s:6543/postgres?sslmode=require' % POOLER,
                    'postgresql://admin@%s:5432/postgres?sslmode=require' % POOLER,
                    'postgresql://postgres@%s:5432/other?sslmode=require' % POOLER,
                    'postgresql://postgres@203.0.113.7:5432/postgres?sslmode=require',
                    'postgresql://postgres@%s:5432/postgres/x?sslmode=require' % POOLER,
                    'postgresql://postgres@%s:5432/postgres?sslmode=require#frag' % POOLER,
                    'mysql://postgres@%s:5432/postgres?sslmode=require' % POOLER,
                    'postgresql://postgres@%s:5432/postgres?sslmode=require;touch /tmp/x' % POOLER,
                    'postgresql://postgres@%s:5432/postgres?sslmode=require&' % POOLER,
                    '', 'host=x dbname=y'):
            with self.subTest(url=url):
                self.assert_rejected(url)

    def test_isolated_form_requires_an_owned_socket_directory(self):
        self.assert_rejected('postgresql://postgres@localhost:%d/postgres?host=/nonexistent-dir&sslmode=disable' % PORT)
        self.assert_rejected('postgresql://postgres@db.example.com:%d/postgres?host=%s&sslmode=disable' % (PORT, self.sockdir))
        self.assert_rejected('postgresql://postgres@localhost:%d/postgres?host=%s&sslmode=require' % (PORT, self.sockdir))
        self.assert_rejected('postgresql://postgres@localhost:%d/postgres?host=%s/../etc&sslmode=disable' % (PORT, self.sockdir))
        os.chmod(self.sockdir, 0o777)
        self.assert_rejected(self.iso)

    def test_inherited_libpq_settings_never_reach_the_clients(self):
        svc = self.tmp / 'svc.conf'
        svc.write_text('[evil]\nhost=evil.example\nsslmode=disable\n')
        env = dict(PGHOSTADDR='192.0.2.9', PGSERVICE='evil', PGSERVICEFILE=str(svc), PGOPTIONS='-c default_transaction_read_only=off',
                   PGPASSFILE='/tmp/leak', PGSYSCONFDIR=str(self.tmp), PGHOST='evil.example', PGUSER='evil', PGDATABASE='evil',
                   PGPORT='6543', PGSSLMODE='disable')
        r = self.guard(GOOD_PROD, env)
        self.assertEqual(r.returncode, 2)                      # stub psql fails the connection check
        log = self.calls()
        self.assertIn('PGHOST=' + POOLER, log)
        self.assertIn('PGPORT=5432', log)
        self.assertIn('PGUSER=postgres.' + REF, log)
        self.assertIn('PGDATABASE=postgres', log)
        self.assertIn('PGSSLMODE=require', log)
        for name in ('PGHOSTADDR', 'PGSERVICE', 'PGSERVICEFILE', 'PGOPTIONS', 'PGSYSCONFDIR', 'evil'):
            self.assertNotIn(name, log)
        self.assertIn('PGPASSFILE=/dev/null', log)
        self.assertNotIn(SECRET, log + r.stdout + r.stderr)

    def test_accepted_forms_reach_the_client_with_the_confirmed_target(self):
        r = self.guard(GOOD_PROD)
        self.assertIn('MODE=production TARGET=postgres.%s@%s:5432/postgres' % (REF, POOLER), r.stdout)
        self.assertEqual(self.calls().count('psql '), 1)
        self.log.write_text('')
        r = self.guard(self.iso)
        self.assertIn('MODE=isolated TARGET=postgres@%s:%d/postgres' % (self.sockdir, PORT), r.stdout)
        self.assertIn('PGHOST=%s' % self.sockdir, self.calls())

    @unittest.skipUnless(ctypes.util.find_library('pq'), 'libpq not available')
    def test_effective_libpq_target_matches_the_confirmed_target(self):
        lib = ctypes.CDLL(ctypes.util.find_library('pq'))

        class Opt(ctypes.Structure):
            _fields_ = [('keyword', ctypes.c_char_p), ('envvar', ctypes.c_char_p), ('compiled', ctypes.c_char_p),
                        ('val', ctypes.c_char_p), ('label', ctypes.c_char_p), ('dispchar', ctypes.c_char_p), ('dispsize', ctypes.c_int)]
        lib.PQconninfoParse.restype = ctypes.POINTER(Opt)
        lib.PQconninfoParse.argtypes = [ctypes.c_char_p, ctypes.POINTER(ctypes.c_char_p)]

        def effective(url):
            err = ctypes.c_char_p()
            ptr = lib.PQconninfoParse(url.encode(), ctypes.byref(err))
            self.assertTrue(ptr, err.value)
            out, i = {}, 0
            while ptr[i].keyword:
                if ptr[i].val:
                    out[ptr[i].keyword.decode()] = ptr[i].val.decode()
                i += 1
            return out
        for url, want in ((GOOD_PROD, dict(host=POOLER, port='5432', user='postgres.' + REF, dbname='postgres', sslmode='require')),
                          (self.iso, dict(host=str(self.sockdir), port=str(PORT), user='postgres', dbname='postgres', sslmode='disable'))):
            r = subprocess.run(['bash', '-c', '. "$CUT/lib-guard.sh"; SD=$CUT; fin_guard >/dev/null; echo "$FIN_CLI_URL"'], capture_output=True, text=True,
                               env=dict(os.environ, CUT=str(CUT), FIN_URL=url, SD=str(CUT)))
            got = effective(r.stdout.strip())
            for k, v in want.items():
                self.assertEqual(got.get(k), v, (k, r.stdout))
            for k in got:
                self.assertIn(k, set(want) | {'sslmode', 'client_encoding'}, k)   # no hostaddr/password/service/options

    # FIX-02 -------------------------------------------------------------------------------------------------
    def test_duplicate_and_encoded_tls_parameters_are_rejected(self):
        b = 'postgresql://postgres.%s@%s:5432/postgres' % (REF, POOLER)
        for q in ('sslmode=require&sslmode=disable', 'sslmode=disable&sslmode=require', 'sslmode=require&sslmode=require',
                  '%73slmode=require', 'sslmode%3Drequire', 'ssl%6Dode=require', 'sslmode=req%75ire', 'SSLMODE=require',
                  'sslmode=disable', 'sslmode=prefer', 'sslmode=allow', 'sslmode=verify-ca', 'sslmode=', '', 'sslmode'):
            with self.subTest(query=q):
                self.assert_rejected(b + ('?' + q if q else ''))

    def test_tls_settings_that_are_accepted(self):
        for ssl in ('require',):
            self.log.write_text('')
            r = self.guard('postgresql://postgres.%s@%s:5432/postgres?sslmode=%s' % (REF, POOLER, ssl))
            self.assertIn('PGSSLMODE=' + ssl, self.calls())
        self.log.write_text('')
        r = self.guard('postgresql://postgres.%s@%s:5432/postgres?sslmode=verify-full' % (REF, POOLER))
        self.assertEqual(r.returncode, 2)
        self.assertIn('verify-full needs PGSSLROOTCERT', r.stdout)
        self.assertEqual(self.calls(), '')
        ca = self.tmp / 'ca.crt'
        ca.write_text('x')
        r = self.guard('postgresql://postgres.%s@%s:5432/postgres?sslmode=verify-full' % (REF, POOLER), {'PGSSLROOTCERT': str(ca)})
        self.assertIn('PGSSLMODE=verify-full', self.calls())
        self.assertIn('PGSSLROOTCERT=' + str(ca), self.calls())

    # FIX-03 -------------------------------------------------------------------------------------------------
    def test_passwords_in_any_url_position_are_rejected_without_echo(self):
        for url in ('postgresql://postgres.%s:%s@%s:5432/postgres?sslmode=require' % (REF, SECRET, POOLER),
                    'postgresql://postgres.%s:@%s:5432/postgres?sslmode=require' % (REF, POOLER),
                    GOOD_PROD + '&password=' + SECRET, GOOD_PROD + '&pass%77ord=' + SECRET, GOOD_PROD + '&%70assword=' + SECRET,
                    GOOD_PROD + '&password=a&password=b', GOOD_PROD + '&passfile=/tmp/x', GOOD_PROD + '&sslpassword=' + SECRET,
                    'postgresql://postgres.%s:%%53ecret@%s:5432/postgres?sslmode=require' % (REF, POOLER)):
            with self.subTest(url=url.replace(SECRET, '***')):
                self.assert_rejected(url)

    def test_password_free_url_is_accepted_and_password_only_via_environment(self):
        r = self.guard(GOOD_PROD)
        self.assertIn('PGPASSWORD=<set>', self.calls())
        self.assertNotIn(SECRET, self.calls() + r.stdout + r.stderr)

    # FIX-08: pooler login user != PostgreSQL role ----------------------------------------------------------
    def ident_stub(self, ident):
        write_exec(self.stubs / 'psql', '#!/usr/bin/env bash\n{ echo "psql $*"; env | grep "^PG" | grep -v PGPASSWORD | sort; } >>"$STUB_LOG"\ncase "$*" in *current_user*session_user*) echo "%s";; *) exit 1;; esac\n' % ident)

    def run_apply_stage_a(self, url, target):
        wd = self.tmp / 'wd'
        if not wd.exists():
            shutil.copytree(MIG.parent, wd / 'supabase')
            for f in (wd / 'supabase/migrations').glob('202612020001*'):
                f.unlink()
        return self.guard(url, {'WD_P18': str(wd)}, 'stage-a-phase18.sh', ('--apply', '--confirm-target', target))

    def test_pooler_login_user_with_backend_role_postgres_is_accepted(self):
        self.ident_stub('postgres|postgres|postgres|true')
        r = self.guard(GOOD_PROD)
        self.assertNotIn('ABORT', r.stdout, r.stdout)
        self.assertIn('EXPECTED_DB_ROLE=postgres', r.stdout)
        self.assertIn('TARGET=postgres.%s@%s:5432/postgres' % (REF, POOLER), r.stdout)       # login user stays project-qualified
        self.assertIn('PGUSER=postgres.' + REF, self.calls())

    def test_wrong_backend_role_database_or_tls_abort_before_any_write(self):
        target = 'postgres.%s@%s:5432/postgres' % (REF, POOLER)
        for ident in ('postgres.%s|postgres.%s|postgres|true' % (REF, REF), 'postgres|admin|postgres|true', 'admin|postgres|postgres|true',
                      'postgres|postgres|other|true', 'postgres|postgres|postgres|false', 'postgres|postgres|postgres|null', ''):
            with self.subTest(ident=ident):
                self.log.write_text('')
                self.ident_stub(ident)
                r = self.run_apply_stage_a(GOOD_PROD, target)
                self.assertEqual(r.returncode, 2, r.stdout)
                self.assertIn('ABORT', r.stdout)
                self.assertNotIn('npx', self.calls())                                        # no migration run
                self.assertEqual(self.calls().count('psql '), 1, self.calls())                # only the identity query

    def test_invalid_pooler_and_direct_login_forms_are_rejected(self):
        for url in ('postgresql://postgres@%s:5432/postgres?sslmode=require' % POOLER,                 # pooler user without project ref
                    'postgresql://postgres.short@%s:5432/postgres?sslmode=require' % POOLER,
                    'postgresql://postgres.%s.extra@%s:5432/postgres?sslmode=require' % (REF, POOLER),
                    'postgresql://postgres.%s@db.%s.supabase.co:5432/postgres?sslmode=require' % (REF, REF),   # direct needs plain postgres
                    'postgresql://admin.%s@%s:5432/postgres?sslmode=require' % (REF, POOLER),
                    'postgresql://POSTGRES.%s@%s:5432/postgres?sslmode=require' % (REF, POOLER)):
            with self.subTest(url=url):
                self.assert_rejected(url)

    def test_direct_connection_user_and_role(self):
        self.ident_stub('postgres|postgres|postgres|true')
        r = self.guard('postgresql://postgres@db.%s.supabase.co:5432/postgres?sslmode=require' % REF)
        self.assertIn('EXPECTED_DB_ROLE=postgres', r.stdout)
        self.assertNotIn('ABORT', r.stdout)

    def test_isolated_socket_role_equals_login_user(self):
        self.ident_stub('postgres|postgres|postgres|false')
        r = self.guard(self.iso)
        self.assertNotIn('ABORT', r.stdout, r.stdout)
        self.log.write_text('')
        self.ident_stub('other|other|postgres|false')
        r = self.guard(self.iso)
        self.assertIn('ABORT: connected role/database differs', r.stdout)

    def test_confirmed_target_must_match_the_pooler_login_user_exactly(self):
        self.ident_stub('postgres|postgres|postgres|true')
        r = self.run_apply_stage_a(GOOD_PROD, 'postgres@%s:5432/postgres' % POOLER)                 # role name instead of login user
        self.assertEqual(r.returncode, 2)
        self.assertIn('--confirm-target', r.stdout)
        self.assertEqual(self.calls(), '')

    # approvals / integrity (offline part of the nine earlier negative tests) --------------------------------
    def test_apply_requires_the_exact_confirmed_target(self):
        wd = self.tmp / 'wd'
        shutil.copytree(MIG.parent, wd / 'supabase')
        for f in list((wd / 'supabase/migrations').glob('*')):
            if f.name.startswith('202612020001'):
                f.unlink()
        for args in (('--apply',), ('--apply', '--confirm-target', 'postgres@other:5432/postgres')):
            r = self.guard(self.iso, {'WD_P18': str(wd)}, 'stage-a-phase18.sh', args)
            self.assertEqual(r.returncode, 2, r.stdout)
            self.assertIn('--confirm-target', r.stdout)
        self.assertEqual(self.calls(), '')

    def test_environment_flags_do_not_authorise_anything(self):
        wd = self.tmp / 'wdfull'
        shutil.copytree(MIG.parent, wd / 'supabase')
        r = self.guard(self.iso, {'APPLY': 'yes', 'P18_VERIFIED': 'yes', 'WD_FULL': str(wd)}, 'stage-b-sec.sh')
        self.assertEqual(r.returncode, 2)
        self.assertIn('--p18-verified', r.stdout)
        self.assertEqual(self.calls(), '')

    def test_tampered_migration_or_tooling_aborts_before_any_client(self):
        wd = self.tmp / 'wd'
        shutil.copytree(MIG.parent, wd / 'supabase')
        for f in (wd / 'supabase/migrations').glob('202612020001*'):
            f.unlink()
        with (wd / 'supabase/migrations/202611300001_finance_filing_only.sql').open('a') as f:
            f.write('-- x\n')
        r = self.guard(self.iso, {'WD_P18': str(wd)}, 'stage-a-phase18.sh')
        self.assertEqual(r.returncode, 2)
        self.assertIn('migration checksum mismatch', r.stdout)
        copy = self.tmp / 'cut'
        shutil.copytree(CUT, copy)
        with (copy / 'stage-a-phase18.sh').open('a') as f:
            f.write('# x\n')
        r = self.run_script('stage-a-phase18.sh', env={'FIN_URL': self.iso}, cut=copy)
        self.assertIn('differ from CUTOVER-SHA256SUMS', r.stdout)
        self.assertEqual(self.calls(), '')

    def test_manifest_and_syntax(self):
        self.assertEqual(subprocess.run(['sha256sum', '-c', '--quiet', 'CUTOVER-SHA256SUMS'], cwd=CUT).returncode, 0)
        listed = {line.split()[-1] for line in (CUT / 'CUTOVER-SHA256SUMS').read_text().splitlines()}
        actual = {p.name for p in CUT.iterdir() if p.is_file() and p.name != 'CUTOVER-SHA256SUMS'}
        self.assertEqual(listed, actual)
        for p in CUT.glob('*.sh'):
            self.assertEqual(subprocess.run(['bash', '-n', str(p)]).returncode, 0, p)
        for p in list(CUT.glob('*.py')) + [HERE / 'capture-db-backup.py', HERE / 'share-db-session.py']:
            compile(p.read_text(), str(p), 'exec')
        pins = {l.split()[1]: l.split()[0] for l in (CUT / 'lib-guard.sh').read_text().split("PINS='")[1].split("'")[0].splitlines()}
        for p in MIG.glob('*.sql'):
            self.assertEqual(hashlib.sha256(p.read_bytes()).hexdigest(), pins[p.name], p.name)


@unittest.skipUnless((PG_BIN / 'initdb').exists(), 'PostgreSQL 17 binaries not available')
class Database(Base):
    template = None

    @classmethod
    def setUpClass(cls):
        cls.tdir = Path(tempfile.mkdtemp(prefix='p19t-', dir='/tmp'))
        tsock = Path(tempfile.mkdtemp(prefix='pc', dir='/tmp'))
        env = {'PATH': '%s:/usr/bin:/bin' % PG_BIN, 'PGHOST': str(tsock), 'PGPORT': str(PORT), 'PGUSER': 'sec_bootstrap', 'PGDATABASE': 'postgres'}
        run = lambda *a, **k: subprocess.run(list(a), env=env, check=True, capture_output=True, text=True, **k)
        run('initdb', '-D', str(cls.tdir / 'data'), '-U', 'sec_bootstrap', '--auth-local=trust', '--auth-host=reject', '--no-locale')
        run('pg_ctl', '-D', str(cls.tdir / 'data'), '-l', str(cls.tdir / 'log'), '-w', '-o',
            "-c listen_addresses='' -c unix_socket_directories='%s' -p %d -c max_connections=20" % (tsock, PORT), 'start')
        psql = lambda *a, **k: run('psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', *a, **k)
        psql('-f', str(HERE / 'security-fixture.sql'))
        psql('-c', 'create schema supabase_migrations authorization postgres; create table supabase_migrations.schema_migrations(version text primary key, statements text[], name text); alter table supabase_migrations.schema_migrations owner to postgres; grant create on database postgres to postgres;')
        for f in sorted(MIG.glob('*.sql'))[:4]:
            psql('-c', 'set role postgres', '-f', str(f))
            psql('-c', "insert into supabase_migrations.schema_migrations(version,name) values ('%s','%s')" % tuple(f.name[:-4].split('_', 1)))
        run('pg_ctl', '-D', str(cls.tdir / 'data'), '-m', 'fast', '-w', 'stop')
        shutil.rmtree(tsock, True)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tdir, True)

    def setUp(self):
        super().setUp()
        self.sock = Path(tempfile.mkdtemp(prefix='pc', dir='/tmp'))
        self.addCleanup(shutil.rmtree, self.sock, True)
        self.data = self.tmp / 'data'
        shutil.copytree(self.tdir / 'data', self.data, symlinks=True)
        subprocess.run([str(PG_BIN / 'pg_ctl'), '-D', str(self.data), '-l', str(self.tmp / 'log'), '-w', '-o',
                        "-c listen_addresses='' -c unix_socket_directories='%s' -p %d -c max_connections=20" % (self.sock, PORT), 'start'],
                       check=True, capture_output=True)
        self.addCleanup(lambda: subprocess.run([str(PG_BIN / 'pg_ctl'), '-D', str(self.data), '-m', 'immediate', 'stop'], capture_output=True))
        self.stubs = self.tmp / 'stubs'
        self.stubs.mkdir()
        write_exec(self.stubs / 'npx', NPX_STUB)
        write_exec(self.stubs / 'psql', PSQL_WRAP)
        self.state = self.tmp / 'state'
        self.state.mkdir()
        self.marks = self.tmp / 'marks'
        self.marks.mkdir()
        self.url = 'postgresql://postgres@localhost:%d/postgres?host=%s&sslmode=disable' % (PORT, self.sock)
        self.target = 'postgres@%s:%d/postgres' % (self.sock, PORT)
        self.wd18, self.wdfull = self.tmp / 'wd18', self.tmp / 'wdfull'
        for wd, n in ((self.wd18, 5), (self.wdfull, 6)):
            (wd / 'supabase/migrations').mkdir(parents=True)
            for f in sorted(MIG.glob('*.sql'))[:n]:
                shutil.copy(f, wd / 'supabase/migrations' / f.name)
        self.env = dict(FIN_URL=self.url, WD_P18=str(self.wd18), WD_FULL=str(self.wdfull), STUB_STATE=str(self.state), STUB_MARKS=str(self.marks),
                        REAL_PSQL=str(PG_BIN / 'psql'))

    # helpers
    def sql(self, text, user='postgres'):
        r = subprocess.run([str(PG_BIN / 'psql'), '-XqAt', '-v', 'ON_ERROR_STOP=1', '-h', str(self.sock), '-p', str(PORT), '-U', user, '-d', 'postgres', '-c', text],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout.strip()

    def script(self, name, *args, env=None, timeout=180):
        return self.run_script(name, args, env=dict(self.env, **(env or {})), timeout=timeout)

    def apply(self, name, *args, env=None):
        return self.script(name, '--apply', '--confirm-target', self.target, *args, env=env)

    def close_gate(self):
        r = self.script('gate-ctl.sh', 'close', '--apply', '--confirm-target', self.target)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def history(self):
        return self.sql("select string_agg(version,',' order by version) from supabase_migrations.schema_migrations").split(',')

    def new_rpc(self):
        return self.sql("select coalesce((select has_function_privilege('service_role',oid,'EXECUTE')::text from pg_proc where proname='finance_store_annual_filing'),'absent')")

    def popen(self, name, *args, env=None):
        e = {'PATH': '%s:%s:/usr/bin:/bin' % (self.stubs, PG_BIN), 'HOME': str(self.home), 'STUB_LOG': str(self.log), 'PGPASSWORD': SECRET}
        e.update(self.env)
        e.update(env or {})
        return subprocess.Popen([str(CUT / name), *args], env=e, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)

    def wait_for(self, path, timeout=60):
        end = time.time() + timeout
        while time.time() < end:
            if Path(path).exists():
                return
            time.sleep(0.1)
        self.fail('timed out waiting for ' + str(path))

    # --- normal flow ---------------------------------------------------------------------------------------
    def test_normal_stage_a_stage_b_and_acl_restore(self):
        pre = self.script('approval-a-preimage.sh', env={'PREIMAGE_ROOT': str(self.tmp)})
        self.assertEqual(pre.returncode, 0, pre.stdout + pre.stderr)       # synthetic ACLs equal the verified originals
        pdir = [l.split('=', 1)[1] for l in pre.stdout.splitlines() if l.startswith('PREIMAGE_DIRECTORY=')][0]
        self.assertEqual(oct(os.stat(pdir).st_mode & 0o777), '0o700')
        self.assertEqual(self.script('approval-a-close-gate.sh', '--preimage', pdir).returncode, 0)          # dry run
        (Path(pdir) / 'preimage.txt').write_text('tampered')
        self.assertEqual(self.apply('approval-a-close-gate.sh', '--preimage', pdir).returncode, 2)
        self.assertEqual(self.new_rpc(), 'absent')
        self.assertEqual(self.sql("select count(*) from pg_proc where proname='finance_stage_fundamentals' and has_function_privilege('service_role',oid,'EXECUTE')"), '1')
        pre = self.script('approval-a-preimage.sh', env={'PREIMAGE_ROOT': str(self.tmp)})
        pdir = [l.split('=', 1)[1] for l in pre.stdout.splitlines() if l.startswith('PREIMAGE_DIRECTORY=')][0]
        c = self.apply('approval-a-close-gate.sh', '--preimage', pdir)
        self.assertEqual(c.returncode, 0, c.stdout + c.stderr)
        dry = self.script('stage-a-phase18.sh', env={'APPLY': 'yes'})
        self.assertEqual(dry.returncode, 0, dry.stdout)
        self.assertIn('Dry run only', dry.stdout)
        self.assertEqual(len(self.history()), 4)
        a = self.apply('stage-a-phase18.sh')
        self.assertEqual(a.returncode, 0, a.stdout + a.stderr)
        self.assertEqual(len(self.history()), 5)
        self.assertEqual(self.new_rpc(), 'false')
        again = self.apply('stage-a-phase18.sh')
        self.assertEqual(again.returncode, 2)
        self.assertIn('recover-phase18-rpc.sh', again.stdout)
        b = self.apply('stage-b-sec.sh', '--p18-verified')
        self.assertEqual(b.returncode, 0, b.stdout + b.stderr)
        self.assertEqual(len(self.history()), 6)
        o = self.script('gate-ctl.sh', 'open-after-phase18', '--apply', '--confirm-target', self.target)
        self.assertEqual(o.returncode, 0, o.stdout)
        self.assertEqual(self.sql("select count(*) from pg_proc where proname in ('finance_stage_fundamentals','finance_review_fundamentals','finance_store_annual_filing') and has_function_privilege('service_role',oid,'EXECUTE')"), '3')

    def test_stage_a_requires_closed_gate_and_expected_history(self):
        r = self.apply('stage-a-phase18.sh')
        self.assertEqual(r.returncode, 2)
        self.assertIn('write gate is not closed', r.stdout)
        self.close_gate()
        self.sql("insert into supabase_migrations.schema_migrations(version,name) values ('202699999999','x')")
        for name in ('stage-a-phase18.sh', 'recover-phase18-rpc.sh'):
            r = self.apply(name)
            self.assertEqual(r.returncode, 2, name + r.stdout)
        self.assertEqual(len(self.history()), 5)

    def test_stage_b_is_blocked_before_phase18_and_without_the_flag(self):
        self.close_gate()
        self.assertEqual(self.apply('stage-b-sec.sh').returncode, 2)
        r = self.apply('stage-b-sec.sh', '--p18-verified')
        self.assertEqual(r.returncode, 2)
        self.assertIn('unexpected history', r.stdout)

    # --- interruption ---------------------------------------------------------------------------------------
    def interrupted(self, sig, when):
        self.close_gate()
        env = {'STUB_SLEEP_BEFORE_COMMIT': '6'} if when == 'before' else {'STUB_SLEEP_AFTER_COMMIT': '60'}
        p = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target, env=env)
        self.wait_for(self.marks / ('started' if when == 'before' else 'committed'))
        if when == 'before':
            time.sleep(1.5)
        os.kill(p.pid, sig)
        out = p.communicate(timeout=120)[0]
        return p.returncode, out

    def test_sigterm_before_commit_rolls_back_and_exposes_nothing(self):
        rc, out = self.interrupted(signal.SIGTERM, 'before')
        self.assertEqual(rc, 143, out)
        self.assertEqual(len(self.history()), 4)
        self.assertEqual(self.new_rpc(), 'absent')

    def after_commit(self, sig, code):
        rc, out = self.interrupted(sig, 'after')
        self.assertEqual(rc, code, out)
        self.assertEqual(len(self.history()), 5, out)
        self.assertEqual(self.new_rpc(), 'false', out)
        self.assertIn('exposure_window_upper_bound', out)

    def test_sigterm_after_commit_closes_the_new_rpc(self):
        self.after_commit(signal.SIGTERM, 143)

    def test_sigint_after_commit_closes_the_new_rpc(self):
        self.after_commit(signal.SIGINT, 130)

    def test_sighup_after_commit_closes_the_new_rpc(self):
        self.after_commit(signal.SIGHUP, 129)

    def test_sigkill_leaves_exposure_and_explicit_recovery_closes_it(self):
        self.close_gate()
        p = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target, env={'STUB_SLEEP_AFTER_COMMIT': '60'})
        self.wait_for(self.marks / 'committed')
        os.killpg(p.pid, signal.SIGKILL)
        p.communicate()
        self.assertEqual(self.new_rpc(), 'true')                       # exposure persists after SIGKILL
        blocked = self.apply('stage-b-sec.sh', '--p18-verified')
        self.assertEqual(blocked.returncode, 2)
        self.assertIn('recover-phase18-rpc.sh', blocked.stdout)
        again = self.apply('stage-a-phase18.sh')
        self.assertEqual(again.returncode, 2)
        status = self.script('recover-phase18-rpc.sh')
        self.assertEqual(status.returncode, 1, status.stdout)
        self.assertEqual(self.new_rpc(), 'true')                       # status is read-only
        r = self.apply('recover-phase18-rpc.sh')
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertEqual(self.new_rpc(), 'false')
        hist = self.history()
        for _ in range(2):                                              # idempotent
            self.assertEqual(self.apply('recover-phase18-rpc.sh').returncode, 0)
        self.assertEqual(self.history(), hist)
        self.assertEqual(self.apply('stage-b-sec.sh', '--p18-verified').returncode, 0)

    def test_revoke_retry_and_critical_paths(self):
        self.close_gate()
        r = self.apply('stage-a-phase18.sh', env={'STUB_REVOKE_FAILS': '1'})       # first attempt fails, retry succeeds
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(self.new_rpc(), 'false')

    def test_all_revoke_attempts_failing_is_critical_and_recoverable(self):
        self.close_gate()
        r = self.apply('stage-a-phase18.sh', env={'STUB_REVOKE_FAILS': '100'})
        self.assertEqual(r.returncode, 3, r.stdout)
        self.assertIn('CRITICAL', r.stdout)
        self.assertIn('recover-phase18-rpc.sh', r.stdout)
        self.assertEqual(self.new_rpc(), 'true')
        self.assertEqual(self.apply('stage-b-sec.sh', '--p18-verified').returncode, 2)
        self.assertEqual(self.apply('recover-phase18-rpc.sh').returncode, 0)
        self.assertEqual(self.new_rpc(), 'false')

    def test_pending_drain_stops_with_exit_4(self):
        self.close_gate()
        bg = subprocess.Popen([str(PG_BIN / 'psql'), '-XqAt', '-h', str(self.sock), '-p', str(PORT), '-U', 'postgres', '-d', 'postgres',
                               '-c', 'begin; select pg_sleep(40); rollback;'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(bg.kill)
        time.sleep(1)
        r = self.apply('stage-a-phase18.sh')
        self.assertEqual(r.returncode, 4, r.stdout)
        self.assertIn('pre-revoke transactions still open', r.stdout)
        self.assertEqual(self.new_rpc(), 'false')
        self.sql("select pg_terminate_backend(pid) from pg_stat_activity where query like '%pg_sleep(40)%' and pid<>pg_backend_pid()")
        bg.wait(timeout=20)
        time.sleep(1)
        self.assertEqual(self.apply('recover-phase18-rpc.sh').returncode, 0)

    def test_lock_conflict_fails_without_changes(self):
        self.close_gate()
        bg = subprocess.Popen([str(PG_BIN / 'psql'), '-XqAt', '-h', str(self.sock), '-p', str(PORT), '-U', 'postgres', '-d', 'postgres',
                               '-c', 'begin; lock table public.finance_issuers in row exclusive mode; select pg_sleep(30); rollback;'],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(bg.kill)
        time.sleep(1)
        r = self.apply('stage-a-phase18.sh')
        self.assertEqual(r.returncode, 1, r.stdout)
        self.assertEqual(len(self.history()), 4)
        self.assertEqual(self.new_rpc(), 'absent')
        self.sql("select pg_terminate_backend(pid) from pg_stat_activity where query like '%finance_issuers%' and pid<>pg_backend_pid()")
        bg.wait(timeout=20)

    def test_recovery_is_a_no_op_before_phase18(self):
        self.close_gate()
        r = self.apply('recover-phase18-rpc.sh')
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertEqual(len(self.history()), 4)


if __name__ == '__main__':
    unittest.main(verbosity=2)
