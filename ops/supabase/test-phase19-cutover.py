#!/usr/bin/env python3
"""Offline regression tests for the Phase 19 cutover tooling. No production connection, no credentials.

Offline guard tests use stub psql/npx clients that only record how they were called.
Database tests run the real scripts against a synthetic native PostgreSQL 17 cluster (Unix socket) with a stub
Supabase CLI that applies the real migrations through psql, so COMMIT/interruption semantics are real.
"""
import ctypes
import ctypes.util
import fcntl
import hashlib
import importlib.util
import json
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
# This suite covers the Phase 19 cutover set only. Its names come from the tooling's own pins, never from a directory listing,
# so adding a later migration to the repository neither breaks these tests nor enters the cutover.
PINNED = {l.split()[1]: l.split()[0] for l in (CUT / 'lib-guard.sh').read_text().split("PINS='")[1].split("'")[0].splitlines()}
CUTOVER_FILES = [MIG / name for name in PINNED]
LEAK = 'grant execute on function public.finance_store_annual_filing(jsonb) to service_role;\n'    # injected UNEXPECTED grant


def make_workdir(wd, count):
    (wd / 'supabase/migrations').mkdir(parents=True)
    for f in CUTOVER_FILES[:count]:
        shutil.copy(f, wd / 'supabase/migrations' / f.name)

NPX_STUB = r'''#!/usr/bin/env python3
# Worker standing in for the real Supabase CLI binary. It is a GRANDCHILD of the supervised command (npm -> wrapper -> worker -> psql)
# and installs NO signal forwarding: killing only the top process leaves it running, exactly like the npm wrapper chain.
import json, os, signal, subprocess, sys, tempfile, time
from pathlib import Path
a = sys.argv[1:]
log = os.environ.get('STUB_LOG')
if log:
    with open(log, 'a') as f: f.write('cli ' + ' '.join(a) + '\n')
wd = Path(a[a.index('--workdir') + 1])
dry = '--dry-run' in a
def psql(*args):
    return subprocess.run(['psql', '-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', *args], text=True, capture_output=True)
r = psql('-c', 'select version from supabase_migrations.schema_migrations order by 1')
if r.returncode: print('{"_tag":"Error","error":{"code":"DbConnectError"}}'); sys.exit(1)
remote = r.stdout.split()
local = sorted(p.name for p in (wd / 'supabase/migrations').glob('*.sql'))
if any(v not in [n.split('_')[0] for n in local] for v in remote):
    print('{"_tag":"Error","error":{"code":"DbPushHistoryError"}}'); sys.exit(1)
pending = [n for n in local if n.split('_')[0] not in remote]
if dry:
    print('DRY RUN'); print(json.dumps({'upToDate': not pending, 'dryRun': True, 'migrations': pending})); sys.exit(0)
marks = Path(os.environ['STUB_MARKS']) if os.environ.get('STUB_MARKS') else None
if os.environ.get('STUB_IGNORE_TERM'):
    for sg in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP): signal.signal(sg, signal.SIG_IGN)
if os.environ.get('STUB_ESCAPE'): os.setsid()                     # leaves the supervised process group
if marks: (marks / 'spawned').write_text(str(os.getpid()))
if os.environ.get('STUB_SLEEP_BEFORE_LOCK'): time.sleep(float(os.environ['STUB_SLEEP_BEFORE_LOCK']))
for name in pending:
    print('Applying migration %s...' % name, flush=True)
    if os.environ.get('STUB_FAIL_BEFORE_COMMIT'):
        print('{"_tag":"Error","error":{"code":"DbPushApplyError"}}'); sys.exit(1)
    text = (wd / 'supabase/migrations' / name).read_text()
    ver, nm = name[:-4].split('_', 1)
    i = text.rindex('commit;')
    sleep = os.environ.get('STUB_SLEEP_BEFORE_COMMIT')
    leak = os.environ.get('STUB_LEAK_GRANT')          # an UNEXPECTED grant, after the migration's own closing check
    if leak and ver == '202611300001':
        text = text[:i] + 'grant execute on function public.finance_store_annual_filing(jsonb) to %s;\n' % leak + text[i:]
        i = text.rindex('commit;')
    # Like the real CLI (supabase 3.5.0, see rehearse-cutover.py): the file's own COMMIT ends the migration, and the history
    # row is written AFTERWARDS in a separate transaction. A run can therefore stop with the schema applied and no history.
    text = text[:i] + ('select pg_sleep(%s);\n' % sleep if sleep else '') + text[i:]
    with tempfile.NamedTemporaryFile('w', suffix='.sql', delete=False) as f: f.write(text)
    if marks: (marks / 'started').write_text('1')
    p = subprocess.run(['psql', '-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', '-f', f.name], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    if p.returncode or 'ERROR' in p.stderr:
        print('{"_tag":"Error","error":{"code":"DbPushApplyError","message":"%s"}}' % (p.stderr.strip().splitlines() or ['psql failed'])[0][:120]); sys.exit(1)
    if marks: (marks / 'schema-committed').write_text('1')
    if os.environ.get('STUB_SLEEP_BEFORE_HISTORY'): time.sleep(float(os.environ['STUB_SLEEP_BEFORE_HISTORY']))
    if os.environ.get('STUB_LOSE_HISTORY'):           # connection lost between the file's COMMIT and the history write
        print('{"_tag":"Error","error":{"code":"DbPushApplyError"}}'); sys.exit(1)
    if psql('-c', "insert into supabase_migrations.schema_migrations(version,name) values ('%s','%s')" % (ver, nm)).returncode:
        print('{"_tag":"Error","error":{"code":"DbPushApplyError"}}'); sys.exit(1)
    if marks: (marks / 'committed').write_text('1')
    if os.environ.get('STUB_SLEEP_AFTER_COMMIT'): time.sleep(float(os.environ['STUB_SLEEP_AFTER_COMMIT']))
print(json.dumps({'upToDate': False, 'dryRun': False, 'migrations': pending, 'message': 'Finished supabase db push.'}))
'''
WRAPPER_BIN = r'''#!/usr/bin/env python3
# Stand-in for the node wrapper that npm runs: spawns the real worker as a child and does NOT forward signals.
import os, subprocess, sys, time
from pathlib import Path
marks = os.environ.get('STUB_MARKS')
push = 'db' in sys.argv and 'push' in sys.argv and '--dry-run' not in sys.argv
if push and marks: (Path(marks) / 'wrapper').write_text(str(os.getpid()))
if push and os.environ.get('STUB_WRAPPER_DELAY'): time.sleep(float(os.environ['STUB_WRAPPER_DELAY']))
child = subprocess.Popen([sys.executable, os.environ['STUB_WORKER'], *sys.argv[1:]])
if push and os.environ.get('STUB_WRAPPER_EXIT_EARLY'): time.sleep(1.0); sys.exit(1)      # wrapper dies, worker keeps running
sys.exit(child.wait())
'''
NPX_SHIM = r'''#!/usr/bin/env bash
# emulates: npx --yes supabase@3.5.0 <args>   (real npm exec on a local synthetic package when npm exists)
shift 2
if [ -n "${STUB_NPM:-}" ]; then exec "$STUB_NPM" exec --offline --yes --package="$STUB_PKG" -- supabase "$@"; fi
exec python3 "$STUB_PKG/bin/supabase" "$@"
'''
PSQL_WRAP = r'''#!/usr/bin/env bash
if [ -n "${STUB_FAIL_MATCH:-}" ] && [[ "$*" == *"$STUB_FAIL_MATCH"* ]]; then exit "${STUB_FAIL_CODE:-61}"; fi   # injected psql exit
if [ -n "${STUB_PAUSE_MATCH:-}" ] && [[ "$*" == *"$STUB_PAUSE_MATCH"* ]]; then   # synchronisation point: announce, wait for "go"
  : >"$STUB_STATE/paused.$STUB_NAME"
  for _ in $(seq 1 1200); do [ -e "$STUB_STATE/go.$STUB_NAME" ] && break; sleep 0.05; done
fi
case " $* " in *gate-close-after-phase18-safe.sql*)
  echo run >>"$STUB_STATE/revokes"
  if [ -n "${STUB_BEFORE_REVOKE:-}" ] && [ ! -e "$STUB_STATE/before" ]; then        # the stage changes between decision and write
    : >"$STUB_STATE/before"
    "$REAL_PSQL" -XqAt -w -v ON_ERROR_STOP=1 -f "$STUB_BEFORE_REVOKE" >/dev/null 2>"$STUB_STATE/hook.err"
  fi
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
        e = {'PATH': ':'.join(x for x in (str(stubs or self.stubs), str(PG_BIN), '/usr/bin', '/bin', getattr(self, 'node_path', '')) if x), 'HOME': str(self.home), 'STUB_LOG': str(self.log),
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
            make_workdir(wd, 5)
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

    # FIX-09: process-group safety of the supervisor ---------------------------------------------------------
    def sg(self, script):
        """Run bash with lib-guard's group helpers; returns CompletedProcess (stdout carries markers)."""
        return subprocess.run(['bash', '-c', '. "$CUT/lib-guard.sh"; ' + script], capture_output=True, text=True, timeout=60,
                              env={'PATH': '/usr/bin:/bin', 'CUT': str(CUT), 'SD': str(CUT), 'FIN_KILL_WAIT': '1'})

    def test_stop_group_refuses_invalid_and_own_groups(self):
        for g in ('', '0', '1', '-5', 'abc', '12;ls', '1 2'):
            with self.subTest(group=g):
                r = self.sg('stop_group "%s"; echo rc=$?' % g)
                self.assertIn('rc=1', r.stdout)
        r = self.sg('stop_group "$(ps -o pgid= -p $$ | tr -d " ")"; echo rc=$?')                # this script's own group
        self.assertIn('rc=1', r.stdout)
        self.assertIn('REFUSED', r.stdout)
        r = self.sg('sleep 30 & stop_group "$(ps -o pgid= -p $PPID | tr -d " ")"; echo rc=$?; kill %1')   # the parent's group
        self.assertIn('rc=1', r.stdout)

    def test_stop_group_kills_only_the_given_group(self):
        r = self.sg('set -m; sleep 60 & G=$!; sleep 61 & H=$!; set +m; stop_group $G; echo rc=$?; '
                    'group_alive $G && echo G-alive || echo G-dead; group_alive $H && echo H-alive || echo H-dead; kill $H')
        self.assertIn('rc=0', r.stdout)
        self.assertIn('G-dead', r.stdout)
        self.assertIn('H-alive', r.stdout)

    def test_stop_group_on_an_empty_group_is_a_noop(self):
        r = self.sg('stop_group 4194000; echo rc=$?')
        self.assertIn('rc=0', r.stdout)

    def test_stage_a_uses_a_dedicated_process_group_and_no_broad_kill(self):
        text = (CUT / 'stage-a-phase18.sh').read_text() + (CUT / 'lib-guard.sh').read_text()
        self.assertIn('set -m', text)
        for banned in ('pkill', 'killall'):
            self.assertNotIn(banned, text)

    # FIX-10: the run record follows the project, not the URL form --------------------------------------------
    def test_run_record_is_shared_by_pooler_and_direct_urls_of_one_project(self):
        def paths(url):
            r = subprocess.run(['bash', '-c', 'set -u; . "$CUT/lib-guard.sh"; fin_guard >/dev/null; echo "$MIG_PATH $MARKER"'], capture_output=True, text=True,
                               env={'PATH': '/usr/bin:/bin', 'CUT': str(CUT), 'SD': str(CUT), 'FIN_URL': url, 'HOME': str(self.home)})
            return r.stdout.split()
        pooler = paths(GOOD_PROD)
        direct = paths('postgresql://postgres@db.%s.supabase.co:5432/postgres?sslmode=require' % REF)
        other = paths(GOOD_PROD.replace(REF, 'z' * 20))
        self.assertEqual((pooler[0], direct[0]), ('pooler', 'direct'))
        self.assertEqual(pooler[1], direct[1])
        self.assertNotEqual(pooler[1], other[1])
        self.assertNotIn(REF, pooler[1])

    # approvals / integrity (offline part of the nine earlier negative tests) --------------------------------
    def test_apply_requires_the_exact_confirmed_target(self):
        wd = self.tmp / 'wd'
        make_workdir(wd, 5)
        for args in (('--apply',), ('--apply', '--confirm-target', 'postgres@other:5432/postgres')):
            r = self.guard(self.iso, {'WD_P18': str(wd)}, 'stage-a-phase18.sh', args)
            self.assertEqual(r.returncode, 2, r.stdout)
            self.assertIn('--confirm-target', r.stdout)
        self.assertEqual(self.calls(), '')

    def test_environment_flags_do_not_authorise_anything(self):
        wd = self.tmp / 'wdfull'
        make_workdir(wd, 6)
        r = self.guard(self.iso, {'APPLY': 'yes', 'P18_VERIFIED': 'yes', 'WD_FULL': str(wd)}, 'stage-b-sec.sh')
        self.assertEqual(r.returncode, 2)
        self.assertIn('--p18-verified', r.stdout)
        self.assertEqual(self.calls(), '')

    def test_tampered_migration_or_tooling_aborts_before_any_client(self):
        wd = self.tmp / 'wd'
        make_workdir(wd, 5)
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

    def test_apply_files_check_accepts_only_the_pinned_migrations(self):
        repo = self.tmp / 'repo'
        shutil.copytree(CUT, repo / 'ops/supabase/phase19-cutover')
        make_workdir(repo, 6)
        git = lambda *a: subprocess.run(['git', '-C', str(repo), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', *a], check=True, capture_output=True)
        git('init', '-q')
        def check():
            git('add', '-A'); git('commit', '-qm', 'x', '--allow-empty')
            return subprocess.run([str(repo / 'ops/supabase/phase19-cutover/check-apply-files.sh')], capture_output=True, text=True)
        r = check()
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertIn('result=IDENTICAL', r.stdout)
        f = repo / 'supabase/migrations/202611300001_finance_filing_only.sql'
        original = f.read_text()
        f.write_text(original + 'grant execute on function public.finance_store_annual_filing(jsonb) to service_role;\n')
        r = check()
        self.assertEqual(r.returncode, 1, r.stdout)
        self.assertIn('MISMATCH', r.stdout)
        f.write_text(original)
        (repo / 'supabase/migrations/202611290001_extra.sql').write_text('select 1;\n')
        r = check()
        self.assertEqual(r.returncode, 1, r.stdout)
        self.assertIn('UNEXPECTED', r.stdout)

    def test_manifest_and_syntax(self):
        self.assertEqual(subprocess.run(['sha256sum', '-c', '--quiet', 'CUTOVER-SHA256SUMS'], cwd=CUT).returncode, 0)
        listed = {line.split()[-1] for line in (CUT / 'CUTOVER-SHA256SUMS').read_text().splitlines()}
        actual = {p.name for p in CUT.iterdir() if p.is_file() and p.name != 'CUTOVER-SHA256SUMS'}
        self.assertEqual(listed, actual)
        for p in CUT.glob('*.sh'):
            self.assertEqual(subprocess.run(['bash', '-n', str(p)]).returncode, 0, p)
        for p in list(CUT.glob('*.py')) + [HERE / 'capture-db-backup.py', HERE / 'share-db-session.py']:
            compile(p.read_text(), str(p), 'exec')
        self.assertEqual(len(PINNED), 6)
        for p in CUTOVER_FILES:
            self.assertEqual(hashlib.sha256(p.read_bytes()).hexdigest(), PINNED[p.name], p.name)


@unittest.skipUnless((PG_BIN / 'initdb').exists(), 'PostgreSQL 17 binaries not available')
class Database(Base):
    template = None

    @classmethod
    def setUpClass(cls):
        cls.tdir = Path(tempfile.mkdtemp(prefix='p19t-', dir='/tmp'))
        (cls.tdir / 'npmcache').mkdir()
        cls.npm_ok = False                                      # probe: can this npm run a local package offline?
        npm = shutil.which('npm')
        if npm and os.environ.get('P19_NO_NPM') is None:
            probe = cls.tdir / 'probe'
            (probe / 'bin').mkdir(parents=True)
            (probe / 'package.json').write_text('{"name":"probe-cli","version":"1.0.0","bin":{"supabase":"bin/supabase"}}')
            write_exec(probe / 'bin/supabase', '#!/bin/sh\necho probe-ok\n')
            try:
                r = subprocess.run([npm, 'exec', '--offline', '--yes', '--package=' + str(probe), '--', 'supabase'], capture_output=True, text=True, timeout=120,
                                   env={'PATH': '%s:/usr/bin:/bin' % Path(npm).parent, 'HOME': str(cls.tdir), 'npm_config_cache': str(cls.tdir / 'npmcache'),
                                        'npm_config_update_notifier': 'false'})
                cls.npm_ok = 'probe-ok' in r.stdout
            except Exception:
                pass
        print('migration fixture uses the real npm wrapper: %s' % cls.npm_ok, file=sys.stderr, flush=True)
        tsock = Path(tempfile.mkdtemp(prefix='pc', dir='/tmp'))
        env = {'PATH': '%s:/usr/bin:/bin' % PG_BIN, 'PGHOST': str(tsock), 'PGPORT': str(PORT), 'PGUSER': 'sec_bootstrap', 'PGDATABASE': 'postgres'}
        run = lambda *a, **k: subprocess.run(list(a), env=env, check=True, capture_output=True, text=True, **k)
        run('initdb', '-D', str(cls.tdir / 'data'), '-U', 'sec_bootstrap', '--auth-local=trust', '--auth-host=reject', '--no-locale')
        run('pg_ctl', '-D', str(cls.tdir / 'data'), '-l', str(cls.tdir / 'log'), '-w', '-o',
            "-c listen_addresses='' -c unix_socket_directories='%s' -p %d -c max_connections=20" % (tsock, PORT), 'start')
        psql = lambda *a, **k: run('psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', *a, **k)
        psql('-f', str(HERE / 'security-fixture.sql'))
        psql('-c', 'create schema supabase_migrations authorization postgres; create table supabase_migrations.schema_migrations(version text primary key, statements text[], name text); alter table supabase_migrations.schema_migrations owner to postgres; grant create on database postgres to postgres;')
        for f in CUTOVER_FILES[:4]:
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
        write_exec(self.stubs / 'npx', NPX_SHIM)
        write_exec(self.stubs / 'psql', PSQL_WRAP)
        self.pkg = self.tmp / 'fakecli'
        (self.pkg / 'bin').mkdir(parents=True)
        (self.pkg / 'package.json').write_text('{"name":"fake-supabase","version":"3.5.0","bin":{"supabase":"bin/supabase"}}')
        write_exec(self.pkg / 'bin/supabase', WRAPPER_BIN)
        write_exec(self.tmp / 'worker.py', NPX_STUB)
        npm = shutil.which('npm')
        self.use_npm = bool(npm) and self.npm_ok
        self.node_path = ''
        self.addCleanup(self.reap_stragglers)
        self.state = self.tmp / 'state'
        self.state.mkdir()
        self.marks = self.tmp / 'marks'
        self.marks.mkdir()
        self.url = 'postgresql://postgres@localhost:%d/postgres?host=%s&sslmode=disable' % (PORT, self.sock)
        self.target = 'postgres@%s:%d/postgres' % (self.sock, PORT)
        self.wd18, self.wdfull = self.tmp / 'wd18', self.tmp / 'wdfull'
        for wd, n in ((self.wd18, 5), (self.wdfull, 6)):
            make_workdir(wd, n)
        self.env = dict(FIN_URL=self.url, WD_P18=str(self.wd18), WD_FULL=str(self.wdfull), STUB_STATE=str(self.state), STUB_MARKS=str(self.marks),
                        REAL_PSQL=str(PG_BIN / 'psql'), STUB_PKG=str(self.pkg), STUB_WORKER=str(self.tmp / 'worker.py'),
                        FIN_KILL_WAIT='3', FIN_LOCK_WAIT='20', FIN_SESSION_WAIT='20')
        if self.use_npm:
            self.env.update(STUB_NPM=npm, npm_config_cache=str(self.tdir / 'npmcache'), npm_config_update_notifier='false',
                            npm_config_audit='false', npm_config_fund='false', npm_config_loglevel='silent')
            self.node_path = str(Path(npm).parent)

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

    def revoke(self, env=None):
        """Recovery WITH the separate revoke approval (both flags, exact function and target)."""
        return self.apply('recover-phase18-rpc.sh', '--revoke-exposed', '--confirm-revoke', '%s@%s' % (self.FN, self.target), env=env)

    def close_gate(self):
        r = self.script('gate-ctl.sh', 'close', '--apply', '--confirm-target', self.target)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def revoke_runs(self):
        f = self.state / 'revokes'
        return len(f.read_text().split()) if f.exists() else 0

    def history(self):
        return self.sql("select string_agg(version,',' order by version) from supabase_migrations.schema_migrations").split(',')

    def new_rpc(self):
        return self.sql("select coalesce((select has_function_privilege('service_role',oid,'EXECUTE')::text from pg_proc where proname='finance_store_annual_filing'),'absent')")

    def popen(self, name, *args, env=None):
        e = {'PATH': ':'.join(x for x in (str(self.stubs), str(PG_BIN), '/usr/bin', '/bin', self.node_path) if x), 'HOME': str(self.home), 'STUB_LOG': str(self.log), 'PGPASSWORD': SECRET}
        e.update(self.env)
        e.update(env or {})
        return subprocess.Popen([str(CUT / name), *args], env=e, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)

    def reap_stragglers(self):
        """Test hygiene: kill any process still running from this test's temporary tree."""
        me = os.getpid()
        for d in Path('/proc').iterdir():
            if d.name.isdigit() and int(d.name) != me:
                try:
                    if str(self.tmp) in (d / 'cmdline').read_bytes().decode(errors='ignore'):
                        os.kill(int(d.name), signal.SIGKILL)
                except (OSError, ValueError):
                    pass

    def alive(self, pid):
        try:
            return Path('/proc/%d/stat' % pid).read_text().rsplit(')', 1)[1].split()[0] != 'Z'
        except OSError:
            return False

    def mark_pid(self, name):
        return int((self.marks / name).read_text())

    def wait_lock(self, timeout=60):
        end = time.time() + timeout
        while time.time() < end:
            if self.sql("select count(*) from pg_locks where locktype='relation' and relation='public.finance_fundamental_snapshots'::regclass and mode='AccessExclusiveLock' and granted") != '0':
                return
            time.sleep(0.1)
        self.fail('migration never took its lock')

    def stage_a_run(self, sig, ready, env=None, after=None):
        """Start Stage A with --apply, wait for `ready`, send `sig` to the script only (like a terminal would), return (rc, output)."""
        self.close_gate()
        p = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target, env=env)
        ready()
        if after:
            time.sleep(after)
        os.kill(p.pid, sig)
        out = p.communicate(timeout=180)[0]
        if p.returncode in (0, 129, 130, 143):                      # a clean stop was claimed: checked BEFORE reap_stragglers can hide a leak
            self.assertEqual(self.leftovers(), [], out)
        return p.returncode, out

    def no_late_commit(self, pid=None, wait=8):
        """The delayed-commit window: the worker/psql chain must be gone and history must stay unchanged."""
        before = self.history()
        time.sleep(wait)
        self.assertEqual(self.history(), before, 'a migration committed after the interruption was handled')
        if pid:
            self.assertFalse(self.alive(pid), 'worker still running')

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
        self.assertEqual((self.leftovers(), self.markers()), ([], []))
        self.assertEqual(self.revoke_runs(), 0)                       # FIX-14: the normal path verifies only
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

    def test_fixture_reproduces_wrapper_only_kill_defect(self):
        """Pre-fix behaviour: signalling only the top process leaves the real worker alive and it COMMITS later."""
        e = {'PATH': ':'.join(x for x in (str(self.stubs), str(PG_BIN), '/usr/bin', '/bin', self.node_path) if x), 'HOME': str(self.home),
             'PGHOST': str(self.sock), 'PGPORT': str(PORT), 'PGUSER': 'postgres', 'PGDATABASE': 'postgres', 'STUB_SLEEP_BEFORE_COMMIT': '5'}
        e.update(self.env)
        p = subprocess.Popen(['npx', '--yes', 'supabase@3.5.0', 'db', 'push', '--skip-vault', '--yes', '--workdir', str(self.wd18)], env=e,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        self.wait_for(self.marks / 'started')
        self.wait_lock()
        worker = self.mark_pid('spawned')
        os.kill(p.pid, signal.SIGTERM)                              # the old supervisor stopped only this pid
        p.wait(timeout=30)
        self.assertTrue(self.alive(worker), 'the worker must survive a top-process-only kill (this is the defect)')
        self.assertEqual(len(self.history()), 4)
        time.sleep(8)
        self.assertEqual(len(self.history()), 5, 'late COMMIT after the supervisor believed the CLI was stopped')
        self.assertEqual(self.new_rpc(), 'false')               # FIX-13: a late COMMIT creates it closed

    def test_sigterm_before_worker_exists(self):
        rc, out = self.stage_a_run(signal.SIGTERM, lambda: self.wait_for(self.marks / 'wrapper'), env={'STUB_WRAPPER_DELAY': '15'})
        self.assertEqual(rc, 143, out)
        self.assertIn('phase18_state=absent migration_group_stopped=yes', out)
        self.assertFalse((self.marks / 'spawned').exists())
        self.no_late_commit()
        self.assertEqual(self.new_rpc(), 'absent')

    def test_sigterm_after_worker_spawn_before_lock(self):
        rc, out = self.stage_a_run(signal.SIGTERM, lambda: self.wait_for(self.marks / 'spawned'), env={'STUB_SLEEP_BEFORE_LOCK': '20'})
        self.assertEqual(rc, 143, out)
        self.assertIn('phase18_state=absent migration_group_stopped=yes', out)
        self.assertFalse(self.alive(self.mark_pid('spawned')))
        self.no_late_commit(wait=6)
        self.assertEqual(self.new_rpc(), 'absent')

    def test_sigterm_while_lock_held_before_commit_rolls_back(self):
        rc, out = self.stage_a_run(signal.SIGTERM, lambda: (self.wait_for(self.marks / 'started'), self.wait_lock()), env={'STUB_SLEEP_BEFORE_COMMIT': '6'})
        self.assertEqual(rc, 143, out)
        self.assertEqual(len(self.history()), 4, out)
        self.assertIn('phase18_state=absent', out)
        self.assertFalse(self.alive(self.mark_pid('spawned')))
        self.no_late_commit(wait=4)
        self.assertEqual(self.new_rpc(), 'absent')

    def before_commit_signal(self, sig, code):
        rc, out = self.stage_a_run(sig, lambda: (self.wait_for(self.marks / 'started'), self.wait_lock()), env={'STUB_SLEEP_BEFORE_COMMIT': '4'})
        self.assertEqual(rc, code, out)
        self.assertEqual(len(self.history()), 4, out)
        self.assertFalse(self.alive(self.mark_pid('spawned')))
        self.no_late_commit(wait=4)

    def test_sigint_before_commit(self):
        self.before_commit_signal(signal.SIGINT, 130)

    def test_sighup_before_commit(self):
        self.before_commit_signal(signal.SIGHUP, 129)

    def test_wrapper_exits_first_and_worker_is_stopped(self):
        self.close_gate()
        p = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target, env={'STUB_WRAPPER_EXIT_EARLY': '1', 'STUB_SLEEP_BEFORE_COMMIT': '12'})
        out = p.communicate(timeout=180)[0]
        self.assertEqual(p.returncode, 1, out)                       # push reported failure; nothing may have been applied
        self.assertIn('phase18_state=absent migration_group_stopped=yes', out)
        self.assertFalse(self.alive(self.mark_pid('spawned')))
        self.no_late_commit(wait=12)
        self.assertEqual(self.new_rpc(), 'absent')

    def test_worker_ignoring_sigterm_is_killed_with_the_group_only(self):
        bystander = subprocess.Popen(['sleep', '120'])                # same user, outside the migration group: must survive
        self.addCleanup(bystander.kill)
        rc, out = self.stage_a_run(signal.SIGTERM, lambda: (self.wait_for(self.marks / 'started'), self.wait_lock()),
                                   env={'STUB_IGNORE_TERM': '1', 'STUB_SLEEP_BEFORE_COMMIT': '8', 'FIN_KILL_WAIT': '2'})
        self.assertEqual(rc, 143, out)
        self.assertIn('SIGKILL to that group only', out)
        self.assertFalse(self.alive(self.mark_pid('spawned')))
        self.assertIsNone(bystander.poll())
        self.no_late_commit(wait=4)

    def test_group_escape_is_not_reported_as_success(self):
        """Process leaving the group (setsid) while holding the lock: it is stopped as a descendant, but the server still holds the
        lock, so the barrier times out -> exit 5, never a success claim. (Escape that cannot be stopped: see lost-tracking tests.)"""
        rc, out = self.stage_a_run(signal.SIGTERM, lambda: (self.wait_for(self.marks / 'started'), self.wait_lock()),
                                   env={'STUB_ESCAPE': '1', 'STUB_SLEEP_BEFORE_COMMIT': '10', 'FIN_LOCK_WAIT': '2', 'FIN_SESSION_WAIT': '2'})
        self.assertEqual(rc, 5, out)
        self.assertIn('CRITICAL', out)
        self.assertIn('Do NOT run Stage B', out)
        self.assertNotIn('RECOVERED', out)
        self.assertFalse(self.alive(self.mark_pid('spawned')))
        self.assertEqual(self.apply('stage-b-sec.sh', '--p18-verified').returncode, 2)
        self.no_late_commit(wait=12)                                    # the server finished the sleep and rolled back
        r = self.apply('recover-phase18-rpc.sh')                        # now: tree proven + barrier passed + direct socket
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertEqual(self.markers(), [])

    def test_history_and_rpc_disagreement_is_uncertain(self):
        self.close_gate()
        self.sql("create function public.finance_store_annual_filing(jsonb) returns void language sql as 'select 1'")
        r = self.apply('recover-phase18-rpc.sh')
        self.assertEqual(r.returncode, 2, r.stdout)                      # history lacks Phase 18 but the function exists
        self.assertIn('no repair', r.stdout)

    def test_signal_with_exposure_is_critical_unrevoked_then_closed_only_with_approval(self):
        rc, out = self.stage_a_run(signal.SIGTERM, lambda: self.wait_for(self.marks / 'committed'),
                                   env={'STUB_SLEEP_AFTER_COMMIT': '60', 'STUB_LEAK_GRANT': 'service_role'})
        self.assertEqual(rc, 3, out)
        self.assert_emergency(out)
        self.assertIn('Do NOT run Stage B', out)
        self.assertEqual((self.new_rpc(), self.revoke_runs()), ('true', 0))
        self.assertEqual(self.apply('stage-b-sec.sh', '--p18-verified').returncode, 2)
        self.assert_closed_but_not_accepted()

    def test_sigkill_before_commit_then_late_commit_then_recovery(self):
        self.close_gate()
        p = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target, env={'STUB_SLEEP_BEFORE_COMMIT': '5'})
        self.wait_for(self.marks / 'started')
        self.wait_lock()
        os.killpg(p.pid, signal.SIGKILL)                               # supervisor gone, nothing can run the revoke
        p.communicate()
        status = self.script('recover-phase18-rpc.sh')
        self.assertEqual(status.returncode, 5, status.stdout)           # state is still NOT_APPLIED ...
        self.assertIn('UNCERTAIN', status.stdout)                       # ... and the recorded run keeps that from meaning "done"
        self.wait_for(self.marks / 'committed', 60)                     # the surviving CLI group commits late
        time.sleep(1)
        self.assertEqual((len(self.history()), self.new_rpc()), (5, 'false'))          # FIX-13: committed closed
        r = self.apply('recover-phase18-rpc.sh')
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertEqual(self.new_rpc(), 'false')

    def test_recover_waits_for_lock_and_reports_applied(self):
        self.close_gate()
        p = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target, env={'STUB_SLEEP_BEFORE_COMMIT': '8'})
        self.wait_for(self.marks / 'started')
        self.wait_lock()
        os.killpg(p.pid, signal.SIGKILL)
        p.communicate()
        r = self.apply('recover-phase18-rpc.sh')                         # runs while the migration still holds its lock
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertIn('phase18_state=applied', r.stdout)                 # waited for the lock, then saw the commit
        self.assertEqual(self.new_rpc(), 'false')

    def after_commit(self, sig, code):
        rc, out = self.interrupted(sig, 'after')
        self.assertEqual(rc, code, out)
        self.assertEqual(len(self.history()), 5, out)
        self.assertEqual(self.new_rpc(), 'false', out)
        self.assertIn('new_rpc_api_exec=0', out)
        self.assertNotIn('CRITICAL', out)
        self.assertEqual(self.revoke_runs(), 0)

    def test_sigterm_after_commit_closes_the_new_rpc(self):
        self.after_commit(signal.SIGTERM, 143)

    def test_sigint_after_commit_closes_the_new_rpc(self):
        self.after_commit(signal.SIGINT, 130)

    def test_sighup_after_commit_closes_the_new_rpc(self):
        self.after_commit(signal.SIGHUP, 129)

    def assert_emergency(self, out):
        for text in ('EMERGENCY', 'NOTHING WAS REVOKED', '--revoke-exposed', '--confirm-revoke', 'gate-close-after-phase18-safe.sql', 'kind=exposure'):
            self.assertIn(text, out)

    def assert_closed_but_not_accepted(self):
        """An approved revoke closes an unexpected grant, but never turns that run into an accepted migration."""
        for _ in range(2):
            r = self.revoke()
            self.assertEqual(r.returncode, 3, r.stdout)
            self.assertIn('NOT accepted', r.stdout)
            self.assertNotIn('RECOVERED', r.stdout)
            self.assertEqual(self.new_rpc(), 'false')
        self.assertGreater(self.revoke_runs(), 0)
        self.assertEqual(len(self.markers()), 1)
        self.assertIn('acl_anomaly=1', self.markers()[0].read_text())
        status = self.script('recover-phase18-rpc.sh')
        self.assertEqual(status.returncode, 3, status.stdout)
        for name, args in (('stage-b-sec.sh', ('--p18-verified',)), ('stage-a-phase18.sh', ())):
            r = self.apply(name, *args)
            self.assertEqual(r.returncode, 2, r.stdout)
            self.assertIn('unexpected-ACL', r.stdout)
        r = self.script('gate-ctl.sh', 'open-after-phase18', '--apply', '--confirm-target', self.target)
        self.assertEqual(r.returncode, 2, r.stdout)

    def killed_after_commit(self, env=None):
        self.close_gate()
        p = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target, env=dict(env or {}, STUB_SLEEP_AFTER_COMMIT='60'))
        self.wait_for(self.marks / 'committed')
        os.killpg(p.pid, signal.SIGKILL)
        p.communicate()

    def test_sigkill_after_commit_leaves_the_rpc_closed_and_recovery_is_idempotent(self):
        self.killed_after_commit()
        self.assertEqual(self.new_rpc(), 'false')                      # FIX-13: nothing to run for the closure itself
        self.assertEqual(self.apply('stage-b-sec.sh', '--p18-verified').returncode, 2)   # the run record still blocks
        self.assertEqual(self.apply('stage-a-phase18.sh').returncode, 2)
        self.assertEqual(self.script('recover-phase18-rpc.sh').returncode, 0)
        self.assertEqual(len(self.markers()), 1)                       # status releases nothing
        hist = self.history()
        for _ in range(2):                                              # idempotent
            r = self.apply('recover-phase18-rpc.sh')
            self.assertEqual(r.returncode, 0, r.stdout)
        self.assertEqual((self.history(), self.new_rpc(), self.markers()), (hist, 'false', []))
        self.assertEqual(self.apply('stage-b-sec.sh', '--p18-verified').returncode, 0)

    def test_sigkill_leaves_exposure_and_only_an_approved_revoke_closes_it(self):
        self.killed_after_commit({'STUB_LEAK_GRANT': 'service_role'})
        self.assertEqual(self.new_rpc(), 'true')                       # exposure persists after SIGKILL
        blocked = self.apply('stage-b-sec.sh', '--p18-verified')
        self.assertEqual(blocked.returncode, 2)
        self.assertIn('recover-phase18-rpc.sh', blocked.stdout)
        status = self.script('recover-phase18-rpc.sh')
        self.assertEqual(status.returncode, 1, status.stdout)
        self.assert_emergency_status(status.stdout)
        self.assertEqual(self.new_rpc(), 'true')                       # status is read-only
        plain = self.apply('recover-phase18-rpc.sh')                    # --apply alone is not a revoke approval
        self.assertEqual(plain.returncode, 3, plain.stdout)
        self.assertIn('recovery_state=EXPOSED_NOT_REVOKED', plain.stdout)
        self.assert_emergency(plain.stdout)
        self.assertEqual((self.new_rpc(), self.revoke_runs(), len(self.markers())), ('true', 0, 1))
        self.assert_closed_but_not_accepted()

    def test_unexpected_public_grant_is_not_revoked_by_stage_a_and_not_accepted(self):
        self.close_gate()
        r = self.apply('stage-a-phase18.sh', env={'STUB_LEAK_GRANT': 'public'})
        self.assertEqual(r.returncode, 3, r.stdout)
        self.assert_emergency(r.stdout)
        self.assertEqual(self.sql("select has_function_privilege('anon','public.finance_store_annual_filing(jsonb)','execute')"), 't')
        self.assertEqual((self.revoke_runs(), self.gate_open_count()), (0, '0'))
        self.assert_closed_but_not_accepted()
        self.assertEqual(self.sql("select has_function_privilege('anon','public.finance_store_annual_filing(jsonb)','execute')"), 'f')

    def test_approved_revoke_retries_and_stays_not_accepted(self):
        self.close_gate()
        self.assertEqual(self.apply('stage-a-phase18.sh', env={'STUB_LEAK_GRANT': 'service_role'}).returncode, 3)
        r = self.revoke(env={'STUB_REVOKE_FAILS': '1'})                       # retry succeeds
        self.assertEqual(r.returncode, 3, r.stdout)
        self.assertIn('NOT accepted', r.stdout)
        self.assertEqual((self.new_rpc(), self.revoke_runs()), ('false', 2))

    def test_all_approved_revoke_attempts_failing_is_critical_and_recoverable(self):
        self.close_gate()
        self.assertEqual(self.apply('stage-a-phase18.sh', env={'STUB_LEAK_GRANT': 'service_role'}).returncode, 3)
        r = self.revoke(env={'STUB_REVOKE_FAILS': '100'})
        self.assertEqual(r.returncode, 3, r.stdout)
        self.assertIn('CRITICAL', r.stdout)
        self.assertEqual(self.new_rpc(), 'true')
        self.assertEqual(self.apply('stage-b-sec.sh', '--p18-verified').returncode, 2)
        (self.state / 'fails').unlink()
        self.assert_closed_but_not_accepted()

    def test_pending_drain_stops_with_exit_4(self):
        self.close_gate()
        bg = subprocess.Popen([str(PG_BIN / 'psql'), '-XqAt', '-h', str(self.sock), '-p', str(PORT), '-U', 'postgres', '-d', 'postgres',
                               '-c', 'begin; select pg_sleep(40); rollback;'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(bg.kill)
        time.sleep(1)
        r = self.apply('stage-a-phase18.sh')
        self.assertEqual(r.returncode, 4, r.stdout)
        self.assertIn('from before the check still open', r.stdout)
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


    # --- FIX-10: descendants that leave the process group ----------------------------------------------------
    def leftovers(self):
        """Live processes started by the scripts of THIS test (identified by the inherited stub environment)."""
        needle = ('STUB_WORKER=' + str(self.tmp / 'worker.py')).encode()
        found = []
        for d in Path('/proc').iterdir():
            if d.name.isdigit() and int(d.name) != os.getpid():
                try:
                    if needle in (d / 'environ').read_bytes().split(b'\0') and self.alive(int(d.name)):
                        found.append((int(d.name), (d / 'cmdline').read_bytes().replace(b'\0', b' ').decode(errors='ignore')[:120]))
                except OSError:
                    pass
        return found

    def markers(self):
        return sorted((self.home / '.finance-phase19-state').glob('*.unresolved'))

    def supervisor_pid(self):
        for d in Path('/proc').iterdir():
            if d.name.isdigit():
                try:
                    argv = (d / 'cmdline').read_bytes().decode(errors='ignore').split('\0')
                except OSError:
                    continue
                if any(a.endswith('supervise-migration.py') for a in argv) and any(a.startswith(str(self.home)) for a in argv):
                    return int(d.name)
        self.fail('no migration supervisor found')

    def escape_before_connect(self, sig, code):
        bystander = subprocess.Popen(['sleep', '120'], start_new_session=True)   # unrelated process: must survive
        self.addCleanup(bystander.kill)
        rc, out = self.stage_a_run(sig, lambda: self.wait_for(self.marks / 'spawned'), env={'STUB_ESCAPE': '1', 'STUB_SLEEP_BEFORE_LOCK': '6'})
        worker = self.mark_pid('spawned')
        survived = self.alive(worker)
        time.sleep(10)                                                # past the point where a surviving worker would commit
        self.assertEqual((survived, len(self.history()), self.new_rpc()), (False, 4, 'absent'),
                         'escaped worker survived the closure verdict / committed late\n' + out)
        self.assertEqual(rc, code, out)
        self.assertIn('left the migration process group', out)
        self.assertIn('phase18_state=absent migration_group_stopped=yes', out)
        self.assertEqual(self.leftovers(), [])
        self.assertEqual(self.markers(), [])
        self.assertIsNone(bystander.poll())

    def test_escape_before_db_connect_sigterm(self):
        self.escape_before_connect(signal.SIGTERM, 143)

    def test_escape_before_db_connect_sigint(self):
        self.escape_before_connect(signal.SIGINT, 130)

    def test_escape_before_db_connect_sighup(self):
        self.escape_before_connect(signal.SIGHUP, 129)

    def test_escape_ignoring_sigterm_with_early_wrapper_exit_is_killed(self):
        self.close_gate()
        r = self.apply('stage-a-phase18.sh', env={'STUB_ESCAPE': '1', 'STUB_IGNORE_TERM': '1', 'STUB_WRAPPER_EXIT_EARLY': '1',
                                                  'STUB_SLEEP_BEFORE_LOCK': '20', 'FIN_KILL_WAIT': '2'})
        self.assertEqual(r.returncode, 1, r.stdout)                  # push failed; the tree is proven gone, nothing applied
        self.assertIn('SIGKILL to that group only', r.stdout)
        self.assertEqual(self.leftovers(), [])
        self.assertEqual(len(self.history()), 4)
        self.assertEqual(self.markers(), [])

    def test_tracking_unavailable_aborts_before_the_push(self):
        cut = self.tmp / 'cut'
        shutil.copytree(CUT, cut)
        sup = cut / 'supervise-migration.py'
        sup.write_text(sup.read_text().replace('PR_SET_CHILD_SUBREAPER, PR_GET_CHILD_SUBREAPER = 36, 37', 'PR_SET_CHILD_SUBREAPER, PR_GET_CHILD_SUBREAPER = 999999, 37'))
        subprocess.run('sha256sum $(awk "{print \\$2}" CUTOVER-SHA256SUMS) > n && mv n CUTOVER-SHA256SUMS', shell=True, cwd=cut, check=True)
        self.close_gate()
        r = self.run_script('stage-a-phase18.sh', ('--apply', '--confirm-target', self.target), env=self.env, cut=cut)
        self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
        self.assertIn('tracking', r.stdout + r.stderr)
        self.assertFalse((self.marks / 'wrapper').exists())
        self.assertEqual(self.markers(), [])
        self.assertEqual(len(self.history()), 4)

    def lose_tracking(self, env):
        """SIGKILL the supervisor (tracking lost), then interrupt Stage A while an escaped worker is still alive."""
        self.close_gate()
        p = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target, env=dict(env, STUB_ESCAPE='1'))
        self.wait_for(self.marks / 'spawned')
        os.kill(self.supervisor_pid(), signal.SIGKILL)
        out = p.communicate(timeout=180)[0]
        return p.returncode, out

    def test_lost_tracking_is_exit_5_and_stays_unresolved_until_the_commit_is_observed(self):
        rc, out = self.lose_tracking({'STUB_SLEEP_BEFORE_LOCK': '25'})
        self.assertEqual(rc, 5, out)
        self.assertIn('CRITICAL', out)
        self.assertIn('Do NOT run Stage B', out)
        self.assertEqual(len(self.markers()), 1)
        self.assertEqual(oct(self.markers()[0].stat().st_mode & 0o777), '0o600')
        self.assertNotIn(SECRET, self.markers()[0].read_text())
        self.assertTrue(self.alive(self.mark_pid('spawned')), 'precondition: the untracked worker is still alive')
        for name, args in (('stage-a-phase18.sh', ()), ('stage-b-sec.sh', ('--p18-verified',))):
            r = self.apply(name, *args)
            self.assertEqual(r.returncode, 2, name + r.stdout)
            self.assertIn('unresolved', r.stdout)
        for action in ('open-before-phase18', 'open-after-phase18'):
            r = self.script('gate-ctl.sh', action, '--apply', '--confirm-target', self.target)
            self.assertEqual(r.returncode, 2, r.stdout)
            self.assertIn('unresolved', r.stdout)
        status = self.script('recover-phase18-rpc.sh')
        self.assertEqual(status.returncode, 5, status.stdout)
        r = self.apply('recover-phase18-rpc.sh')
        self.assertEqual(r.returncode, 5, r.stdout)
        self.assertNotIn('RECOVERED', r.stdout)
        self.assertEqual(len(self.markers()), 1)
        self.wait_for(self.marks / 'committed', 60)                   # the untracked worker commits late
        time.sleep(1)
        self.assertEqual((len(self.history()), self.new_rpc()), (5, 'false'))
        r = self.apply('recover-phase18-rpc.sh')                      # a committed migration cannot commit again
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertEqual(self.new_rpc(), 'false')
        self.assertEqual(self.markers(), [])
        self.assertEqual(self.apply('stage-b-sec.sh', '--p18-verified').returncode, 0)

    def test_unresolved_absent_is_not_released_by_time_or_an_idle_database(self):
        rc, out = self.lose_tracking({'STUB_SLEEP_BEFORE_LOCK': '4', 'STUB_FAIL_BEFORE_COMMIT': '1'})
        self.assertEqual(rc, 5, out)
        time.sleep(7)
        self.assertEqual(self.leftovers(), [])                        # nothing runs any more, but that was never proven
        for _ in range(2):
            r = self.apply('recover-phase18-rpc.sh')
            self.assertEqual(r.returncode, 5, r.stdout)
            self.assertNotIn('RECOVERED', r.stdout)
        self.assertEqual(len(self.markers()), 1)
        self.assertEqual(self.apply('stage-a-phase18.sh').returncode, 2)

    def test_supervisor_proof_survives_a_killed_script_and_resolves_recovery(self):
        self.close_gate()
        p = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target,
                       env={'STUB_SLEEP_BEFORE_LOCK': '3', 'STUB_FAIL_BEFORE_COMMIT': '1'})
        self.wait_for(self.marks / 'spawned')
        os.killpg(p.pid, signal.SIGKILL)
        p.communicate()
        self.assertEqual(len(self.markers()), 1)
        time.sleep(6)                                                 # the supervisor outlives the script and records the proof
        r = self.apply('recover-phase18-rpc.sh')
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertEqual(self.markers(), [])
        self.assertEqual(len(self.history()), 4)

    def test_pooler_path_never_resolves_absent_from_process_exit_alone(self):
        def excluded(path, proven, barrier, state):
            r = subprocess.run(['bash', '-c', '. "$CUT/lib-guard.sh"; future_commit_excluded %s %s %s %s; echo rc=$?' % (path, proven, barrier, state)],
                               capture_output=True, text=True, env={'PATH': '/usr/bin:/bin', 'CUT': str(CUT), 'SD': str(CUT)})
            return 'rc=0' in r.stdout
        self.assertTrue(excluded('direct', 1, 'ok', 'absent'))
        self.assertTrue(excluded('pooler', 0, 'ok', 'applied'))       # history + RPC committed: it cannot commit again
        for case in (('pooler', 1, 'ok', 'absent'), ('direct', 0, 'ok', 'absent'), ('direct', 1, 'timeout', 'absent'),
                     ('direct', 1, 'ok', 'uncertain'), ('direct', 1, 'ok', 'inconsistent'), ('unknown', 1, 'ok', 'absent')):
            with self.subTest(case=case):
                self.assertFalse(excluded(*case))

    # --- FIX-11: transaction identity under backend reuse ----------------------------------------------------
    def open_session(self):
        """One long-lived connection (one backend PID), like a pooler server connection that is reused."""
        p = subprocess.Popen([str(PG_BIN / 'psql'), '-XqAt', '-h', str(self.sock), '-p', str(PORT), '-U', 'postgres', '-d', 'postgres'],
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(p.communicate)
        self.addCleanup(p.kill)
        return p

    def send(self, session, text):
        session.stdin.write(text + "\nselect 'ack';\n")
        session.stdin.flush()
        while True:
            line = session.stdout.readline()
            self.assertTrue(line, 'session ended')
            if line.strip() == 'ack':
                return

    def guard(self, body, env=None):
        """Run lib-guard helpers against the synthetic cluster; returns the CompletedProcess."""
        e = {'PATH': '%s:/usr/bin:/bin' % PG_BIN, 'PGHOST': str(self.sock), 'PGPORT': str(PORT), 'PGUSER': 'postgres', 'PGDATABASE': 'postgres',
             'CUT': str(CUT), 'SD': str(CUT), 'FIN_SESSION_WAIT': '2'}
        e.update(env or {})
        return subprocess.run(['bash', '-c', 'set -u; . "$CUT/lib-guard.sh"; ' + body], env=e, capture_output=True, text=True, timeout=60)

    def baseline(self):
        r = self.guard('session_snapshot')
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout.strip()

    def sessions_gone(self, base, env=None):
        r = self.guard("SESS_BASE='%s'; wait_new_sessions_gone; echo rc=$?" % base, env)
        self.assertIn('rc=', r.stdout, r.stderr)
        return 'rc=0' in r.stdout

    def test_baseline_transaction_that_is_unchanged_is_ignored(self):
        s = self.open_session()
        self.send(s, 'begin; select 1;')
        self.assertTrue(self.sessions_gone(self.baseline()))

    def test_same_backend_new_transaction_is_tracked(self):
        s = self.open_session()
        self.send(s, 'begin; select pg_backend_pid();')               # transaction A
        base = self.baseline()
        self.send(s, 'commit;')
        self.send(s, 'begin; select 1;')                              # transaction B on the same backend
        self.assertFalse(self.sessions_gone(base), 'a new transaction on a baseline backend PID was ignored')
        self.send(s, 'rollback;')
        self.assertTrue(self.sessions_gone(base))

    def test_idle_backend_that_becomes_active_is_tracked(self):
        s = self.open_session()
        self.send(s, 'select 1;')                                     # connected and idle at baseline time
        base = self.baseline()
        self.assertTrue(self.sessions_gone(base))
        self.send(s, 'begin; select 1;')
        self.assertFalse(self.sessions_gone(base))

    def test_new_backend_and_reused_pid_are_tracked(self):
        s = self.open_session()
        self.send(s, 'begin; select 1;')
        pid, started, xact = self.baseline().split('/')
        self.assertFalse(self.sessions_gone(''))                      # a backend that is not in the baseline at all
        # PID reuse cannot be forced on a real server: give the baseline entry the same PID but an older backend/transaction.
        self.assertFalse(self.sessions_gone('%s/%s/%s' % (pid, float(started) - 60, float(xact) - 60)))
        self.assertFalse(self.sessions_gone('%s/%s/%s' % (pid, float(started) - 60, xact)))

    def test_server_side_transaction_before_any_lock_is_waited_for_after_the_client_died(self):
        base = self.baseline()
        p = subprocess.Popen([str(PG_BIN / 'psql'), '-XqAt', '-h', str(self.sock), '-p', str(PORT), '-U', 'postgres', '-d', 'postgres', '-c',
                              'begin; select pg_sleep(6); create table public.late_commit_probe(x int); commit;'],     # one message
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(1.5)
        p.kill()
        p.wait()
        self.assertFalse(self.sessions_gone(base))
        self.assertTrue(self.sessions_gone(base, {'FIN_SESSION_WAIT': '20'}))
        self.assertEqual(self.sql("select to_regclass('public.late_commit_probe') is not null"), 't')   # it did COMMIT late

    def test_unobservable_session_or_failed_query_is_not_treated_as_finished(self):
        s = self.open_session()
        self.send(s, 'select 1;')
        base = self.baseline()
        self.sql('alter role postgres set track_activities = off', user='sec_bootstrap')
        blind = self.open_session()
        self.send(blind, 'select 1;')
        self.assertFalse(self.sessions_gone(base), 'a session with unobservable state was treated as finished')
        self.assertNotEqual(self.guard('session_snapshot').returncode, 0)
        self.assertFalse(self.sessions_gone(base, {'PGHOST': str(self.tmp / 'nowhere')}))
        self.assertFalse(self.sessions_gone('not-a-baseline'))
        self.assertFalse(self.sessions_gone('123,456'))               # the old PID-only format is rejected

    def test_reused_backend_with_a_delayed_commit_is_waited_for(self):
        s = self.open_session()
        self.send(s, 'begin; select 1;')                              # transaction A, part of the baseline
        base = self.baseline()
        self.send(s, 'commit;')
        s.stdin.write("begin\\; select pg_sleep(5)\\; create table public.reuse_probe(x int)\\; commit;\n")   # one message, same backend
        s.stdin.flush()
        time.sleep(1)
        s.kill()                                                      # the client is gone; the server still finishes and COMMITs
        self.assertFalse(self.sessions_gone(base))
        self.assertTrue(self.sessions_gone(base, {'FIN_SESSION_WAIT': '20'}))
        self.assertEqual(self.sql("select to_regclass('public.reuse_probe') is not null"), 't')

    # --- FIX-12: consistent classification in recovery -------------------------------------------------------
    HOOK = r'''#!/usr/bin/env bash
# Commits Phase 18 right AFTER the STUB_HOOK_NTH-th query that matches STUB_HOOK_MATCH has returned.
if [ -n "${STUB_HOOK_MATCH:-}" ] && [[ "$*" == *"$STUB_HOOK_MATCH"* ]] && [ ! -e "$STUB_STATE/hooked" ]; then
  n=$(( $(cat "$STUB_STATE/seen" 2>/dev/null || echo 0) + 1 )); echo $n >"$STUB_STATE/seen"
  [ $n -ge "${STUB_HOOK_NTH:-1}" ] || exec "$REAL_PSQL" "$@"
  out=$("$REAL_PSQL" "$@"); rc=$?
  : >"$STUB_STATE/hooked"
  env -u PGOPTIONS "$REAL_PSQL" -XqAt -w -v ON_ERROR_STOP=1 -f "$STUB_HOOK_SQL" >/dev/null 2>"$STUB_STATE/hook.err"   # not part of the read-only run
  [ -z "$out" ] || printf '%s\n' "$out"; exit $rc
fi
exec "$REAL_PSQL" "$@"
'''

    def phase18_sql(self, leak=False):
        f = MIG / '202611300001_finance_filing_only.sql'
        text = f.read_text()
        i = text.rindex('commit;')
        out = self.tmp / 'phase18-with-history.sql'
        out.write_text(text[:i] + (LEAK if leak else '') + "insert into supabase_migrations.schema_migrations(version,name) values ('202611300001','finance_filing_only');\n" + text[i:])
        return out

    def commit_during_recovery(self, match, nth=1):
        """Both the normal (closed) late commit and an anomalous (granted) one, each at the same injection point."""
        self.close_gate()
        write_exec(self.stubs / 'psql', self.HOOK)
        for leak in (False, True):
            with self.subTest(unexpected_grant=leak):
                if leak:                                              # restart from an unapplied database
                    self.tearDownDatabaseState()
                r = self.apply('recover-phase18-rpc.sh', env={'STUB_HOOK_MATCH': match, 'STUB_HOOK_NTH': str(nth),
                                                              'STUB_HOOK_SQL': str(self.phase18_sql(leak))})
                self.assertTrue((self.state / 'hooked').exists(), 'hook did not fire: ' + r.stdout)
                self.assertEqual((self.state / 'hook.err').read_text().count('ERROR'), 0)
                self.assertEqual(len(self.history()), 5)
                self.assertEqual(r.returncode, 3 if leak else 0, r.stdout)       # an exposed late commit is never reported as clean
                self.assertEqual((self.new_rpc(), self.revoke_runs()), ('true' if leak else 'false', 0), r.stdout)
                self.assertEqual('EMERGENCY' in r.stdout, leak, r.stdout)
                self.assertIn('phase18_state=applied', r.stdout)

    def tearDownDatabaseState(self):
        subprocess.run([str(PG_BIN / 'pg_ctl'), '-D', str(self.data), '-m', 'immediate', 'stop'], check=True, capture_output=True)
        shutil.rmtree(self.data)
        shutil.copytree(self.tdir / 'data', self.data, symlinks=True)
        subprocess.run([str(PG_BIN / 'pg_ctl'), '-D', str(self.data), '-l', str(self.tmp / 'log'), '-w', '-o',
                        "-c listen_addresses='' -c unix_socket_directories='%s' -p %d -c max_connections=20" % (self.sock, PORT), 'start'],
                       check=True, capture_output=True)
        for f in ('hooked', 'seen', 'hook.err'):
            (self.state / f).unlink(missing_ok=True)
        self.close_gate()

    def test_commit_between_history_read_and_later_checks(self):
        self.commit_during_recovery('schema_migrations')              # right after the first history read

    def test_commit_during_the_migration_barrier(self):
        self.commit_during_recovery('pg_locks')

    def test_commit_right_after_the_closure_check(self):
        self.commit_during_recovery('finance_store_annual_filing', nth=3)   # right after the check inside the verification

    def test_catalog_helper_functions_do_not_follow_the_statement_snapshot(self):
        """Why the state query scans pg_proc directly: to_regprocedure() sees commits that the transaction snapshot does not."""
        s = self.open_session()
        self.send(s, 'begin isolation level repeatable read; select count(*) from pg_proc;')
        self.sql("create function public.snapshot_probe() returns int language sql as 'select 1'")
        s.stdin.write("select (to_regprocedure('public.snapshot_probe()') is not null)::int || '|' || (select count(*) from pg_proc where proname='snapshot_probe');\n")
        s.stdin.flush()
        self.assertEqual(s.stdout.readline().strip(), '1|0')

    def test_state_query_classifies_absent_applied_and_inconsistent(self):
        def state():
            r = self.guard('phase18_snapshot; echo "$PHASE18_STATE $API_EXEC"')
            return r.stdout.strip()
        self.assertEqual(state(), 'absent 0')
        self.sql("create function public.finance_store_annual_filing(jsonb) returns void language sql as 'select 1'")
        self.assertTrue(state().startswith('inconsistent '))
        self.sql('drop function public.finance_store_annual_filing(jsonb)')
        self.sql("insert into supabase_migrations.schema_migrations(version,name) values ('202611300001','x')")
        self.assertEqual(state(), 'inconsistent 0')
        r = self.guard('phase18_snapshot; echo "$PHASE18_STATE"', {'PGHOST': str(self.tmp / 'nowhere')})
        self.assertEqual(r.stdout.strip(), 'uncertain')

    def test_recovery_reports_inconsistent_without_any_write(self):
        self.close_gate()
        self.sql("insert into supabase_migrations.schema_migrations(version,name) values ('202611300001','x')")
        hist = self.history()
        for run in (self.script, self.apply):
            r = run('recover-phase18-rpc.sh')
            self.assertEqual(r.returncode, 2, r.stdout)
            self.assertIn('INCONSISTENT', r.stdout)
            self.assertIn('no repair', r.stdout)
        self.assertEqual(self.history(), hist)

    def test_recovery_query_failure_is_not_success(self):
        self.close_gate()
        write_exec(self.stubs / 'psql', '#!/usr/bin/env bash\ncase "$*" in *finance_store_annual_filing*) exit 1;; esac\nexec "$REAL_PSQL" "$@"\n')
        for run in (self.script, self.apply):
            r = run('recover-phase18-rpc.sh')
            self.assertNotEqual(r.returncode, 0, r.stdout)
            self.assertNotIn('RECOVERED', r.stdout)

    def test_status_mode_performs_no_write(self):
        self.close_gate()
        self.assertEqual(self.apply('stage-a-phase18.sh', env={'STUB_LEAK_GRANT': 'service_role'}).returncode, 3)   # exposed + recorded run
        self.sql('alter system set log_statement = \'all\'', user='sec_bootstrap')
        self.sql('select pg_reload_conf()', user='sec_bootstrap')
        time.sleep(0.5)
        offset = (self.tmp / 'log').stat().st_size
        before = [(m.name, m.read_bytes(), m.stat().st_mtime_ns) for m in self.markers()]
        r = self.script('recover-phase18-rpc.sh')
        self.assertEqual(r.returncode, 1, r.stdout)
        self.assertIn('recovery_state=APPLIED', r.stdout)
        time.sleep(0.5)
        logged = (self.tmp / 'log').read_bytes()[offset:].decode(errors='ignore').lower()
        self.assertIn('schema_migrations', logged)                    # the log really captured the status queries
        for verb in ('statement: revoke', 'statement: grant', 'statement: insert', 'statement: update', 'statement: delete',
                     'statement: alter', 'statement: create', 'statement: drop', 'do $$'):
            self.assertNotIn(verb, logged)
        self.assertEqual([(m.name, m.read_bytes(), m.stat().st_mtime_ns) for m in self.markers()], before)
        self.assertEqual(self.new_rpc(), 'true')

    def test_pending_drain_keeps_stage_b_blocked_until_recovery(self):
        self.close_gate()
        bg = self.open_session()
        self.send(bg, 'begin; select 1;')
        self.assertEqual(self.apply('stage-a-phase18.sh').returncode, 4)
        r = self.apply('stage-b-sec.sh', '--p18-verified')
        self.assertEqual(r.returncode, 2, r.stdout)
        self.assertIn('unresolved', r.stdout)
        self.assertEqual(self.apply('recover-phase18-rpc.sh').returncode, 4)
        self.send(bg, 'rollback;')
        self.assertEqual(self.apply('recover-phase18-rpc.sh').returncode, 0)
        self.assertEqual(self.apply('stage-b-sec.sh', '--p18-verified').returncode, 0)

    # --- FIX-13: the migration creates the new RPC closed, inside its own transaction ------------------------
    FN = 'public.finance_store_annual_filing(jsonb)'

    def raw(self, text, user='postgres'):
        return subprocess.run([str(PG_BIN / 'psql'), '-XqAt', '-v', 'ON_ERROR_STOP=1', '-h', str(self.sock), '-p', str(PORT), '-U', user, '-d', 'postgres'],
                              input=text, capture_output=True, text=True)

    def api_exec(self):
        return self.sql("select string_agg(has_function_privilege(r,'%s','execute')::text,',' order by r) from unnest(array['anon','authenticated','service_role']) r" % self.FN)

    def default_privileges(self, grantee):
        self.sql('alter default privileges for role postgres in schema public grant execute on functions to ' + grantee, user='sec_bootstrap')

    def test_phase18_commit_leaves_the_new_rpc_closed_despite_supabase_style_default_grants(self):
        self.default_privileges('public, anon, authenticated, service_role')
        r = self.raw(self.phase18_sql().read_text())
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.api_exec(), 'false,false,false')
        self.assertEqual(self.sql("select count(*) from pg_proc p cross join lateral aclexplode(p.proacl) a where p.oid='%s'::regprocedure and a.grantee<>p.proowner" % self.FN), '0')
        self.assertEqual(self.sql("select has_function_privilege('postgres','%s','execute')" % self.FN), 't')

    def test_phase18_rolls_back_when_an_inherited_privilege_would_remain(self):
        for api in ('anon', 'authenticated', 'service_role'):
            self.sql('create role inherited_%s; grant inherited_%s to %s' % (api, api, api), user='sec_bootstrap')
            with self.subTest(role=api):
                self.default_privileges('inherited_' + api)
                r = self.raw(self.phase18_sql().read_text())
                self.assertNotEqual(r.returncode, 0)
                self.assertIn('must not be executable by API roles', r.stderr)
                self.assertEqual((len(self.history()), self.new_rpc()), (4, 'absent'))
                self.assertEqual(self.sql("select to_regclass('public.finance_annual_filing_observations') is null"), 't')
                self.sql('alter default privileges for role postgres in schema public revoke execute on functions from inherited_' + api, user='sec_bootstrap')

    def test_stage_a_fails_without_changes_when_the_closing_check_fails(self):
        self.sql('create role inherited_x; grant inherited_x to service_role', user='sec_bootstrap')
        self.default_privileges('inherited_x')
        self.close_gate()
        r = self.apply('stage-a-phase18.sh')
        self.assertEqual(r.returncode, 1, r.stdout)
        self.assertEqual((len(self.history()), self.new_rpc(), self.markers()), (4, 'absent', []))

    def test_anomaly_that_cannot_be_recorded_is_still_never_success(self):
        self.close_gate()
        p = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target,
                       env={'STUB_LEAK_GRANT': 'service_role', 'STUB_SLEEP_AFTER_COMMIT': '3'})
        self.wait_for(self.marks / 'spawned')
        self.markers()[0].chmod(0o400)                                # the finding cannot be appended
        out = p.communicate(timeout=180)[0]
        self.assertEqual(p.returncode, 3, out)
        self.assertIn('NOT accepted', out)
        self.assertIn('could not be recorded', out)
        self.assertEqual(len(self.markers()), 1)
        self.assertEqual((self.new_rpc(), self.revoke_runs()), ('true', 0))

    def test_recovery_that_cannot_record_an_anomaly_does_not_release_the_run(self):
        self.killed_after_commit({'STUB_LEAK_GRANT': 'service_role'})
        self.markers()[0].chmod(0o400)
        r = self.apply('recover-phase18-rpc.sh')
        self.assertEqual(r.returncode, 3, r.stdout)
        self.assertNotIn('RECOVERED', r.stdout)
        self.assertEqual(len(self.markers()), 1)

    # --- FIX-15: Approval D --------------------------------------------------------------------------------
    def filing_call(self):
        spec = importlib.util.spec_from_file_location('sec_fixture', HERE / 'test-security.py')
        sec = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(sec)
        p = sec.financial_payload()
        body = dict(mode='observed', instrument=p['instrument'], report=p['reports'][0])
        return 'select public.finance_store_annual_filing(%s::jsonb)' % sec.literal(json.dumps(body))

    def write_as(self, role):
        return self.raw('set role %s; %s;' % (role, self.filing_call()))

    def gate_acl(self):
        return self.sql("select string_agg(proname||':'||coalesce(proacl::text,'null'),' ' order by proname) from pg_proc where pronamespace='public'::regnamespace and proname in ('finance_stage_fundamentals','finance_review_fundamentals','finance_store_annual_filing')")

    def open_d(self):
        return self.script('gate-ctl.sh', 'open-after-phase18', '--apply', '--confirm-target', self.target)

    def stages_a_and_b(self):
        self.close_gate()
        r = self.apply('stage-a-phase18.sh')
        self.assertEqual(r.returncode, 0, r.stdout)
        r = self.apply('stage-b-sec.sh', '--p18-verified')
        self.assertEqual(r.returncode, 0, r.stdout)

    def test_filing_writes_are_denied_until_approval_d_then_work_for_service_role_only(self):
        self.stages_a_and_b()
        self.assertEqual(self.api_exec(), 'false,false,false')            # still closed after SEC
        r = self.write_as('service_role')
        self.assertIn('permission denied for function finance_store_annual_filing', r.stderr)
        o = self.open_d()
        self.assertEqual(o.returncode, 0, o.stdout + o.stderr)
        self.assertEqual(self.api_exec(), 'false,false,true')
        for status in ('stored', 'unchanged'):
            r = self.write_as('service_role')
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn(status, r.stdout)
        self.assertEqual(self.sql('select (select count(*) from public.finance_annual_filings)||\'/\'||(select count(*) from public.finance_annual_accounts)||\'/\'||(select count(*) from public.finance_annual_filing_observations)'), '1/1/1')
        for role in ('anon', 'authenticated'):
            self.assertIn('permission denied', self.write_as(role).stderr)
        self.assertEqual(self.open_d().returncode, 0)                     # idempotent
        # Recovery must not undo a completed Approval D.
        acl = self.gate_acl()
        status = self.script('recover-phase18-rpc.sh')
        self.assertEqual(status.returncode, 0, status.stdout)
        r = self.apply('recover-phase18-rpc.sh')
        self.assertEqual(r.returncode, 2, r.stdout)
        self.assertIn('not applicable after SEC', r.stdout)
        self.assertEqual(self.gate_acl(), acl)

    def test_approval_d_requires_phase18_and_sec(self):
        self.close_gate()
        for _ in ('before Phase 18', 'Phase 18 only'):
            acl = self.gate_acl()
            o = self.open_d()
            self.assertEqual(o.returncode, 1, o.stdout)
            self.assertEqual(self.gate_acl(), acl)
            if self.new_rpc() == 'absent':
                self.assertEqual(self.apply('stage-a-phase18.sh').returncode, 0)

    def test_approval_d_failure_leaves_nothing_partially_open(self):
        self.stages_a_and_b()
        self.sql('create role stranger', user='sec_bootstrap')
        for grantee, option in (('anon', ''), ('public', ''), ('stranger', '')):
            with self.subTest(preexisting=grantee):
                self.sql('grant execute on function %s to %s' % (self.FN, grantee))
                acl = self.gate_acl()
                o = self.open_d()
                self.assertEqual(o.returncode, 1, o.stdout)
                if grantee == 'stranger':                          # only the grant transaction itself knows every grantee
                    self.assertIn('unexpected ACL', o.stderr)
                else:                                              # refused by the SEC verification before any grant
                    self.assertIn('write-rpc-executable', o.stdout)
                    direct = self.raw((CUT / 'gate-open-after-phase18.sql').read_text())
                    self.assertIn('unexpected ACL', direct.stderr)
                self.assertEqual(self.gate_acl(), acl, 'a failed Approval D changed privileges')
                self.assertEqual(self.sql("select has_function_privilege('service_role','public.finance_stage_fundamentals(jsonb)','execute')"), 'f')
                self.sql('revoke execute on function %s from %s' % (self.FN, grantee))
        self.assertEqual(self.open_d().returncode, 0)


    # --- FIX-18: after SEC, recovery without an unresolved run changes nothing -----------------------------------
    def state_dir(self):
        return self.home / '.finance-phase19-state'

    def state_files(self):
        """Run records and evidence (the empty lock file is not a record)."""
        return {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in self.state_dir().glob('*') if p.is_file() and not p.name.endswith('.lock')}

    def sec_sql(self, approval_d=False):
        f = MIG / '202612020001_finance_security_boundary.sql'
        text = f.read_text()
        i = text.rindex('commit;')
        out = self.tmp / ('sec-%d.sql' % approval_d)
        out.write_text(text[:i] + "insert into supabase_migrations.schema_migrations(version,name) values ('202612020001','finance_security_boundary');\n" + text[i:]
                       + ((CUT / 'gate-open-after-phase18.sql').read_text() if approval_d else ''))
        return out

    def run_psql_file(self, path):
        r = self.raw(Path(path).read_text())
        self.assertEqual(r.returncode, 0, r.stderr)

    def record_path(self):
        r = subprocess.run(['bash', '-c', '. "$CUT/lib-guard.sh"; fin_guard >/dev/null; echo "$MARKER"'], capture_output=True, text=True,
                           env={'PATH': '/usr/bin:/bin', 'CUT': str(CUT), 'SD': str(CUT), 'FIN_URL': self.url, 'HOME': str(self.home)})
        return Path(r.stdout.strip())

    def plant_record(self, text=None, mode=0o600):
        path = self.record_path()
        path.parent.mkdir(mode=0o700, exist_ok=True)
        path.write_text('run=20261203T000000Z-1-1\ncreated=2026-12-03T00:00:00Z\npath=direct\nbaseline=\n' if text is None else text)
        path.chmod(mode)
        return path

    def test_recovery_after_approval_d_and_gate_close_changes_nothing_and_reopening_still_works(self):
        self.stages_a_and_b()
        self.assertEqual(self.open_d().returncode, 0)
        self.close_gate()                                                   # closes stage/review only
        self.assertEqual(self.api_exec(), 'false,false,true')
        acl, before = self.gate_acl(), self.state_files()
        self.sql('alter system set log_statement = \'all\'', user='sec_bootstrap')
        self.sql('select pg_reload_conf()', user='sec_bootstrap')
        time.sleep(0.5)
        offset = (self.tmp / 'log').stat().st_size
        status = self.script('recover-phase18-rpc.sh')
        self.assertEqual(status.returncode, 0, status.stdout)
        self.assertIn('recovery_state=POST_SEC', status.stdout)
        self.assertNotIn('--apply', status.stdout)
        r = self.apply('recover-phase18-rpc.sh')
        self.assertEqual(r.returncode, 2, r.stdout)
        self.assertIn('not applicable after SEC', r.stdout)
        time.sleep(0.5)
        logged = (self.tmp / 'log').read_bytes()[offset:].decode(errors='ignore').lower()
        self.assertIn('schema_migrations', logged)                    # the log captured both runs
        for verb in ('statement: revoke', 'statement: grant', 'statement: insert', 'statement: update', 'statement: delete',
                     'statement: alter', 'statement: create', 'statement: drop', 'lock table', 'do $$'):
            self.assertNotIn(verb, logged)
        self.assertEqual((self.gate_acl(), self.revoke_runs(), self.markers(), self.state_files()), (acl, 0, [], before))
        o = self.open_d()
        self.assertEqual(o.returncode, 0, o.stdout + o.stderr)
        self.assertEqual(self.write_as('service_role').returncode, 0)

    def test_stage_a_after_sec_does_not_advise_a_recovery_write(self):
        self.stages_a_and_b()
        r = self.apply('stage-a-phase18.sh')
        self.assertEqual(r.returncode, 2, r.stdout)
        self.assertNotIn('recovery', r.stdout.lower().replace('recover-phase18-rpc.sh is not applicable', ''))

    def test_unexpected_exposure_after_sec_is_left_to_maintenance(self):
        self.stages_a_and_b()
        self.sql('grant execute on function %s to anon' % self.FN)
        acl = self.gate_acl()
        status = self.script('recover-phase18-rpc.sh')
        self.assertEqual(status.returncode, 1, status.stdout)
        self.assertIn('maintenance', status.stdout)
        self.assertNotIn('--apply', status.stdout)
        r = self.apply('recover-phase18-rpc.sh')
        self.assertEqual(r.returncode, 2, r.stdout)
        self.assertIn('maintenance', r.stdout)
        self.assertEqual((self.gate_acl(), self.revoke_runs(), self.markers()), (acl, 0, []))

    DAMAGED = ('', 'garbage\n',
               'run=../../x\ncreated=t\npath=direct\nbaseline=\n',
               'run=20261203T000000Z-1-1\ncreated=t\npath=other\nbaseline=\n',
               'run=20261203T000000Z-1-1\ncreated=t\npath=direct\nbaseline=zz\n',
               'run=20261203T000000Z-1-1\ncreated=t\npath=direct\n',
               'run=20261203T000000Z-1-1\nrun=20261203T000000Z-2-2\ncreated=t\npath=direct\nbaseline=\n',
               'run=20261203T000000Z-1-1\ncreated=t\npath=direct\nbaseline=\nacl_anomaly=0\n')

    def test_damaged_record_after_sec_refuses_every_write(self):
        self.stages_a_and_b()
        self.assertEqual(self.open_d().returncode, 0)
        acl = self.gate_acl()
        for text, mode in [(t, 0o600) for t in self.DAMAGED] + [(None, 0o644)]:
            with self.subTest(record=text, mode=mode):
                path = self.plant_record(text, mode)
                before = self.state_files()
                for r in (self.script('recover-phase18-rpc.sh'), self.apply('recover-phase18-rpc.sh')):
                    self.assertEqual(r.returncode, 2, r.stdout)
                    self.assertIn('record is damaged', r.stdout)
                self.assertEqual((self.gate_acl(), self.revoke_runs(), self.state_files()), (acl, 0, before))
                path.unlink()
        target = self.tmp / 'elsewhere'
        target.write_text('x')
        self.record_path().symlink_to(target)
        self.assertEqual(self.apply('recover-phase18-rpc.sh').returncode, 2)
        self.assertEqual((self.gate_acl(), target.read_text()), (acl, 'x'))

    def test_damaged_record_before_sec_may_close_but_is_never_released(self):
        self.close_gate()
        self.run_psql_file(self.phase18_sql())
        path = self.plant_record('garbage\n')
        r = self.apply('recover-phase18-rpc.sh')
        self.assertEqual(r.returncode, 5, r.stdout)
        self.assertNotIn('RECOVERED', r.stdout)
        self.assertEqual(path.read_text(), 'garbage\n')
        self.sql('grant execute on function %s to service_role' % self.FN)       # real exposure with a damaged record
        r = self.apply('recover-phase18-rpc.sh')
        self.assertEqual((r.returncode, self.new_rpc(), self.revoke_runs()), (3, 'true', 0), r.stdout)
        r = self.revoke()
        self.assertEqual(r.returncode, 3, r.stdout)
        self.assertEqual((self.new_rpc(), path.read_text()), ('false', 'garbage\n'))

    def test_valid_record_after_sec_is_still_resolved_by_recovery(self):
        self.stages_a_and_b()
        self.plant_record()
        r = self.apply('recover-phase18-rpc.sh')
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertEqual((self.markers(), self.revoke_runs()), ([], 0))

    def test_sec_and_approval_d_right_after_the_first_check_leave_recovery_without_writes(self):
        self.close_gate()
        self.run_psql_file(self.phase18_sql())
        write_exec(self.stubs / 'psql', self.HOOK)
        r = self.apply('recover-phase18-rpc.sh', env={'STUB_HOOK_MATCH': 'schema_migrations', 'STUB_HOOK_SQL': str(self.sec_sql(approval_d=True))})
        self.assertEqual((self.state / 'hook.err').read_text().count('ERROR'), 0)
        self.assertEqual(r.returncode, 2, r.stdout)
        self.assertIn('stage changed', r.stdout)
        self.assertEqual((self.api_exec(), self.markers()), ('false,false,true', []))

    def test_sec_and_approval_d_between_the_decision_and_the_revoke_are_rechecked_in_the_database(self):
        self.close_gate()
        self.run_psql_file(self.phase18_sql(leak=True))                         # genuine pre-SEC exposure
        r = self.revoke(env={'STUB_BEFORE_REVOKE': str(self.sec_sql(approval_d=True))})
        self.assertEqual((self.state / 'hook.err').read_text().count('ERROR'), 0)
        self.assertEqual(r.returncode, 3, r.stdout)
        self.assertEqual(self.api_exec(), 'false,false,true', 'recovery revoked the grant that Approval D made')

    def test_uncommitted_sec_history_blocks_the_revoke_instead_of_racing_it(self):
        self.close_gate()
        self.run_psql_file(self.phase18_sql(leak=True))
        s = self.open_session()
        self.send(s, "begin; insert into supabase_migrations.schema_migrations(version,name) values ('202612020001','x');")
        r = self.revoke(env={'FIN_LOCK_WAIT': '1', 'FIN_SESSION_WAIT': '1'})
        self.assertEqual(r.returncode, 3, r.stdout)
        self.assertEqual(self.new_rpc(), 'true')                                # nothing written while the stage was unknown
        self.send(s, 'rollback;')
        self.revoke()
        self.assertEqual(self.new_rpc(), 'false')

    def assert_emergency_status(self, out):
        for text in ('EMERGENCY', 'NOTHING WAS REVOKED', '--confirm-revoke'):
            self.assertIn(text, out)

    # --- revoking needs its own approval ------------------------------------------------------------------------
    def logged_statements(self, run):
        self.sql('alter system set log_statement = \'all\'', user='sec_bootstrap')
        self.sql('select pg_reload_conf()', user='sec_bootstrap')
        time.sleep(0.5)
        offset = (self.tmp / 'log').stat().st_size
        result = run()
        time.sleep(0.5)
        return result, (self.tmp / 'log').read_bytes()[offset:].decode(errors='ignore').lower()

    def test_recovery_apply_without_revoke_approval_writes_nothing_to_the_database(self):
        self.close_gate()
        self.run_psql_file(self.phase18_sql(leak=True))
        acl = self.gate_acl()
        r, logged = self.logged_statements(lambda: self.apply('recover-phase18-rpc.sh', env={'REVOKE_APPROVED': '1', 'REVOKE': '1'}))
        self.assertEqual(r.returncode, 3, r.stdout)
        self.assertIn('schema_migrations', logged)
        for verb in ('statement: revoke', 'statement: grant', 'statement: insert', 'statement: update', 'statement: delete',
                     'statement: alter', 'statement: create', 'statement: drop', 'lock table'):
            self.assertNotIn(verb, logged)
        self.assertEqual((self.gate_acl(), self.revoke_runs(), self.gate_open_count()), (acl, 0, '0'))

    def test_incomplete_or_wrong_revoke_approval_changes_nothing(self):
        self.close_gate()
        self.run_psql_file(self.phase18_sql(leak=True))
        good = '%s@%s' % (self.FN, self.target)
        apply = ('--apply', '--confirm-target', self.target)
        for args in (apply + ('--revoke-exposed',), apply + ('--confirm-revoke', good),
                     apply + ('--revoke-exposed', '--confirm-revoke', self.target),
                     apply + ('--revoke-exposed', '--confirm-revoke', self.FN + '@postgres@other:5432/postgres'),
                     ('--revoke-exposed', '--confirm-revoke', good)):
            with self.subTest(args=args):
                r = self.script('recover-phase18-rpc.sh', *args)
                self.assertEqual(r.returncode, 2, r.stdout)
                self.assertEqual((self.new_rpc(), self.revoke_runs(), self.markers()), ('true', 0, []))
        for name, extra in (('stage-a-phase18.sh', ()), ('stage-b-sec.sh', ('--p18-verified',)), ('gate-ctl.sh', ('close',))):
            r = self.script(name, *extra, *apply, '--revoke-exposed', '--confirm-revoke', good)
            self.assertEqual(r.returncode, 2, name + r.stdout)
            self.assertIn('unknown argument', r.stdout)

    def test_inconsistent_state_is_never_revoked_even_with_approval(self):
        self.close_gate()
        self.run_psql_file(self.phase18_sql(leak=True))
        self.sql("delete from supabase_migrations.schema_migrations where version='202611300001'")
        r = self.revoke()
        self.assertEqual(r.returncode, 2, r.stdout)
        self.assertIn('INCONSISTENT', r.stdout)
        self.assertIn('EMERGENCY', r.stdout)
        self.assertEqual((self.new_rpc(), self.revoke_runs()), ('true', 0))

    # --- post-stage verification --------------------------------------------------------------------------------
    def verify_record(self):
        files = list(self.state_dir().glob('*.verify-failed'))
        return files[0].read_text() if files else None

    def assert_blocked_after_failed_verification(self):
        acl, history = self.gate_acl(), self.history()
        for name, args in (('stage-a-phase18.sh', ()), ('stage-b-sec.sh', ('--p18-verified',)),
                           ('gate-ctl.sh', ('open-before-phase18',)), ('gate-ctl.sh', ('open-after-phase18',))):
            r = self.script(name, *args, '--apply', '--confirm-target', self.target)
            self.assertEqual(r.returncode, 2, name + r.stdout)
            self.assertIn('post-stage verification failed or did not finish', r.stdout)
        self.assertEqual((self.gate_acl(), self.history(), self.revoke_runs()), (acl, history, 0))
        self.assertIsNotNone(self.verify_record())

    def assert_state_recorded(self, label, history_rows):
        reports = list(self.state_dir().glob('*.verify-failed-%s.*.state' % label))
        self.assertEqual(len(reports), 1)
        text = reports[0].read_text()
        self.assertEqual(oct(reports[0].stat().st_mode & 0o777), '0o600')
        self.assertIn('finance_stage_fundamentals(jsonb)|', text)          # effective ACL / write gate at the failure
        self.assertEqual(len(text.split('history=')[1].split('\n')[0].split(',')), history_rows)
        self.assertNotIn(SECRET, text)

    def failed_stage_a(self, env, reason):
        self.close_gate()
        r = self.apply('stage-a-phase18.sh', env=env)
        self.assertEqual(r.returncode, 6, r.stdout + r.stderr)
        self.assertIn('migration_applied=yes', r.stdout)
        self.assertIn('verify=FAIL reason=%s' % reason, r.stdout)
        self.assertEqual((len(self.history()), self.gate_open_count(), self.new_rpc()), (5, '0', 'false'))
        self.assert_state_recorded('phase18', 5)
        self.assert_blocked_after_failed_verification()
        return r

    def test_stage_a_verification_query_failure_is_not_success(self):
        self.failed_stage_a({'STUB_FAIL_MATCH': 'verify-after-phase18.sql'}, 'query-failed')

    def test_stage_a_verification_without_the_pass_line_is_not_success(self):
        self.failed_stage_a({'STUB_FAIL_MATCH': 'verify-after-phase18.sql', 'STUB_FAIL_CODE': '0'}, 'query-failed')

    def test_stage_a_verification_mismatch_is_not_success(self):
        self.sql('alter event trigger ensure_rls disable', user='sec_bootstrap')
        r = self.failed_stage_a(None, 'mismatch')
        self.assertIn('ensure-rls', r.stdout)

    def failed_stage_b(self, env=None, before_verify=None):
        self.close_gate()
        self.assertEqual(self.apply('stage-a-phase18.sh').returncode, 0)
        args = ('stage-b-sec.sh', '--p18-verified', '--apply', '--confirm-target', self.target)
        if before_verify:
            p = self.popen(*args, env={'STUB_PAUSE_MATCH': 'verify-after-sec.sql', 'STUB_NAME': 'v'})
            self.wait_for(self.state / 'paused.v')
            self.sql(before_verify, user='sec_bootstrap')
            (self.state / 'go.v').write_text('')
            out = p.communicate(timeout=180)[0]
            code = p.returncode
        else:
            r = self.script(*args, env=env)
            code, out = r.returncode, r.stdout
        self.assertEqual(code, 6, out)
        self.assertIn('sec_recorded=yes', out)
        self.assertIn('verification=FAILED', out)
        self.assertEqual((len(self.history()), self.gate_open_count(), self.new_rpc()), (6, '0', 'false'))
        self.assert_state_recorded('sec', 6)
        self.assert_blocked_after_failed_verification()
        return out

    def test_stage_b_verification_query_failure_is_not_success(self):
        self.assertIn('reason=query-failed', self.failed_stage_b({'STUB_FAIL_MATCH': 'verify-after-sec.sql'}))

    def test_stage_b_verification_mismatch_is_not_success(self):
        out = self.failed_stage_b(before_verify='grant select on public.finance_published_fundamentals to anon')
        self.assertIn('reason=mismatch', out)
        self.assertIn('view-api-select', out)

    def test_verification_that_never_finished_still_blocks(self):
        self.close_gate()
        p = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target, env={'STUB_PAUSE_MATCH': 'verify-after-phase18.sql', 'STUB_NAME': 'v'})
        self.wait_for(self.state / 'paused.v')
        os.killpg(p.pid, signal.SIGKILL)
        p.communicate()
        self.assertIn('status=pending', self.verify_record())
        self.assert_blocked_after_failed_verification()

    def test_stage_b_and_approval_d_reverify_the_database_without_any_local_record(self):
        self.close_gate()
        self.assertEqual(self.apply('stage-a-phase18.sh').returncode, 0)
        self.sql('alter event trigger ensure_rls disable', user='sec_bootstrap')
        r = self.apply('stage-b-sec.sh', '--p18-verified')
        self.assertEqual(r.returncode, 2, r.stdout)
        self.assertIn('Phase 18 verification does not pass', r.stdout)
        self.assertEqual(len(self.history()), 5)
        self.sql('alter event trigger ensure_rls enable', user='sec_bootstrap')
        self.assertEqual(self.apply('stage-b-sec.sh', '--p18-verified').returncode, 0)
        self.sql('grant select on public.finance_published_fundamentals to anon')
        acl = self.gate_acl()
        o = self.open_d()
        self.assertEqual(o.returncode, 1, o.stdout)
        self.assertIn('view-api-select', o.stdout)
        self.assertEqual(self.gate_acl(), acl)

    # --- one writer per target (FIX-19); a loser never touches the winner's record or evidence --------------------
    def lib(self, body, url=None):
        """bash with lib-guard loaded for the synthetic target (state under the test HOME)."""
        return ['bash', '-c', 'set -u; . "$CUT/lib-guard.sh"; fin_guard >/dev/null; ' + body], dict(
            PATH='%s:/usr/bin:/bin' % PG_BIN, CUT=str(CUT), SD=str(CUT), FIN_URL=url or self.url, HOME=str(self.home), STATE=str(self.state))

    def run_lib(self, body):
        cmd, env = self.lib(body)
        return subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=60)

    def test_marker_create_on_an_existing_record_preserves_its_evidence(self):
        r = self.run_lib('marker_create "" || exit 9; echo PROOF-A >"$PROOF"; echo LOG-A >"$SUPLOG"; p=$PROOF s=$SUPLOG m=$(cat "$MARKER"); '
                         '( marker_create "" ); echo rc=$?; cat "$p" "$s"; [ "$m" = "$(cat "$MARKER")" ] && echo same-record')
        for text in ('rc=1', 'PROOF-A', 'LOG-A', 'same-record'):
            self.assertIn(text, r.stdout, r.stdout + r.stderr)

    def racer(self, name, extra=''):
        cmd, env = self.lib('require_resolved; : >"$STATE/ready.%s"; until [ -e "$STATE/go.%s" ]; do sleep 0.02; done; '
                            'marker_create "" || { echo lost; exit 7; }; echo evidence-%s >"$PROOF"; echo log-%s >"$SUPLOG"; echo "won $PROOF $SUPLOG"; %s' % (name, name, name, name, extra))
        p = subprocess.Popen(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        self.addCleanup(p.kill)
        return p

    def test_two_runs_past_require_resolved_only_one_gets_the_record(self):
        a, b = self.racer('a'), self.racer('b')
        for n in 'ab':
            self.wait_for(self.state / ('ready.' + n))
        (self.state / 'go.a').touch()
        won = a.communicate(timeout=30)[0].split()
        before = self.state_files()
        (self.state / 'go.b').touch()
        self.assertIn('lost', b.communicate(timeout=30)[0])
        self.assertEqual(b.returncode, 7)
        self.assertEqual(self.state_files(), before, 'the losing run changed the winner\'s record or evidence')
        self.assertEqual((Path(won[1]).read_text(), Path(won[2]).read_text()), ('evidence-a\n', 'log-a\n'))

    def test_simultaneous_record_creation_has_exactly_one_winner(self):
        names = [str(i) for i in range(8)]
        ps = [self.racer(n) for n in names]
        for n in names:
            self.wait_for(self.state / ('ready.' + n))
        for n in names:
            (self.state / ('go.' + n)).touch()
        out = [p.communicate(timeout=30)[0] for p in ps]
        self.assertEqual(sorted(p.returncode for p in ps), [0] + [7] * 7, out)
        winner = next(o for o in out if o.startswith('won')).split()
        self.assertTrue(Path(winner[1]).read_text().startswith('evidence-'))

    def test_second_stage_a_is_refused_while_the_first_one_runs(self):
        self.close_gate()
        first = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target, env={'STUB_PAUSE_MATCH': 'INDETERMINATE', 'STUB_NAME': 'a'})
        self.addCleanup(first.kill)
        self.wait_for(self.state / 'paused.a')                      # past require_resolved, no record yet
        second = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target, env={'STUB_PAUSE_MATCH': 'INDETERMINATE', 'STUB_NAME': 'b'})
        self.addCleanup(second.kill)
        end = time.time() + 60
        while second.poll() is None and not (self.state / 'paused.b').exists() and time.time() < end:
            time.sleep(0.05)
        reached = (self.state / 'paused.b').exists()
        (self.state / 'go.a').touch()
        (self.state / 'go.b').touch()
        out1, out2 = first.communicate(timeout=180)[0], second.communicate(timeout=180)[0]
        self.assertFalse(reached, 'both runs passed require_resolved\n' + out2)
        self.assertEqual(second.returncode, 2, out2)
        self.assertIn('another cutover command', out2)
        self.assertEqual(first.returncode, 0, out1)

    def test_writers_are_refused_while_the_target_lock_is_held_and_evidence_is_untouched(self):
        self.close_gate()
        record = self.plant_record()
        evidence = record.parent / (record.name.split('.')[0] + '.20261203T000000Z-1-1.proof')
        evidence.write_text('run=20261203T000000Z-1-1 result=running pgid=0\n')
        before, acl = self.state_files(), self.gate_acl()
        with open(record.parent / (record.name.split('.')[0] + '.lock'), 'w') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            for name, args in (('stage-a-phase18.sh', ()), ('stage-b-sec.sh', ('--p18-verified',)), ('recover-phase18-rpc.sh', ()),
                               ('gate-ctl.sh', None)):
                with self.subTest(script=name):
                    r = (self.apply(name, *args) if args is not None else
                         self.script(name, 'open-before-phase18', '--apply', '--confirm-target', self.target))
                    self.assertEqual(r.returncode, 2, r.stdout)
                    self.assertIn('another cutover command', r.stdout)
            self.assertEqual((self.state_files(), self.gate_acl(), len(self.history())), (before, acl, 4))
            self.assertEqual(self.script('recover-phase18-rpc.sh').returncode, 5)      # status needs no lock
            self.close_gate()                                                          # emergency closing is never blocked
        self.assertFalse((self.marks / 'spawned').exists())

    def test_record_and_evidence_survive_a_second_attempt_after_the_proof_is_written(self):
        self.close_gate()
        first = self.popen('stage-a-phase18.sh', '--apply', '--confirm-target', self.target, env={'STUB_PAUSE_MATCH': 'drain-after-revoke.sql', 'STUB_NAME': 'a'})
        self.addCleanup(first.kill)
        self.wait_for(self.state / 'paused.a')
        before = self.state_files()
        self.assertTrue(any(n.endswith('.proof') and b'result=proven' in v[0] for n, v in before.items()), before)
        r = self.apply('stage-a-phase18.sh')
        self.assertEqual(r.returncode, 2, r.stdout)
        self.assertEqual(self.state_files(), before)
        (self.state / 'go.a').touch()
        out = first.communicate(timeout=180)[0]
        self.assertEqual(first.returncode, 0, out)
        self.assertEqual(self.state_files(), {})

    def test_process_killed_right_after_creating_the_record_stays_blocked(self):
        self.close_gate()
        r = self.run_lib('marker_create "" && kill -KILL $$')
        self.assertEqual(r.returncode, -signal.SIGKILL, r.stderr)
        self.assertEqual(sorted(p.suffix for p in self.state_dir().iterdir()), ['.unresolved'])   # complete record, no temp file
        self.assertEqual(self.apply('stage-a-phase18.sh').returncode, 2)
        r = self.apply('recover-phase18-rpc.sh')                       # no proof that a push never started
        self.assertEqual(r.returncode, 5, r.stdout)
        self.assertEqual(len(self.markers()), 1)

    def test_record_creation_failure_starts_nothing(self):
        self.close_gate()
        self.state_dir().write_text('not a directory')
        r = self.apply('stage-a-phase18.sh')
        self.assertEqual(r.returncode, 2, r.stdout)
        self.assertEqual((len(self.history()), (self.marks / 'spawned').exists()), (4, False))
        self.state_dir().unlink()
        record = self.record_path()
        record.parent.mkdir(mode=0o700)
        record.mkdir()                                                  # something unexpected sits where the record goes
        r = self.apply('stage-a-phase18.sh')
        self.assertEqual(r.returncode, 2, r.stdout)
        self.assertEqual((len(self.history()), (self.marks / 'spawned').exists(), list(record.iterdir())), (4, False, []))

    def test_proof_that_cannot_be_written_starts_no_command(self):
        started = self.tmp / 'command-ran'
        r = subprocess.run([sys.executable, '-I', str(CUT / 'supervise-migration.py'), '--proof', str(self.tmp / 'missing/x.proof'), '--run', 'r',
                            '--log', str(self.tmp / 'sup.log'), '--', 'touch', str(started)], capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 126, r.stderr)
        self.assertFalse(started.exists())

    def test_a_run_cannot_clear_annotate_or_borrow_another_runs_record(self):
        r = self.run_lib('marker_create "" || exit 9; run=$RUN_ID; echo "run=$run result=proven pgid=7 rc=0 escaped=0" >"$PROOF"; before=$(cat "$MARKER" "$PROOF"); '
                         'marker_clear 20000101T000000Z-1-1; echo wrong=$?; marker_clear ""; echo empty=$?; '
                         'tree_proven 20000101T000000Z-1-1; echo borrowed=$?; '
                         'OWN=$RUN_ID; RUN_ID=20000101T000000Z-1-1; record_anomaly; echo annotate=$?; RUN_ID=$OWN; ACL_ANOMALY=0; '
                         '[ "$before" = "$(cat "$MARKER" "$PROOF")" ] && echo untouched; tree_proven "$run"; echo own=$?; marker_clear "$run"; echo cleared=$?; ls "$STATE_DIR"')
        for text in ('wrong=1', 'empty=1', 'borrowed=1', 'annotate=1', 'untouched', 'own=0', 'cleared=0'):
            self.assertIn(text, r.stdout, r.stdout + r.stderr)
        self.assertEqual(self.state_files(), {})


    # --- history is written after the migration file's own COMMIT ---------------------------------------------
    def test_phase18_committed_without_history_is_never_success_and_stays_blocked(self):
        self.close_gate()
        r = self.apply('stage-a-phase18.sh', env={'STUB_LOSE_HISTORY': '1'})
        self.assertEqual(r.returncode, 5, r.stdout + r.stderr)
        self.assertEqual((len(self.history()), self.new_rpc()), (4, 'false'))
        self.assertEqual(len(self.markers()), 1, r.stdout)
        self.assertEqual(self.apply('stage-a-phase18.sh').returncode, 2)
        self.assertEqual(self.apply('stage-b-sec.sh', '--p18-verified').returncode, 2)
        self.assertEqual(self.apply('gate-ctl.sh', 'open-after-phase18').returncode, 2)
        rec = self.apply('recover-phase18-rpc.sh')
        self.assertEqual(rec.returncode, 2, rec.stdout)
        self.assertIn('INCONSISTENT', rec.stdout)
        self.assertEqual((len(self.history()), self.new_rpc(), self.revoke_runs()), (4, 'false', 0))

    def test_sec_committed_without_history_keeps_writes_closed_and_refuses_a_retry(self):
        self.close_gate()
        self.assertEqual(self.apply('stage-a-phase18.sh').returncode, 0)
        r = self.apply('stage-b-sec.sh', '--p18-verified', env={'STUB_LOSE_HISTORY': '1'})
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertEqual(len(self.history()), 5)
        again = self.apply('stage-b-sec.sh', '--p18-verified')
        self.assertEqual(again.returncode, 2, again.stdout)
        self.assertIn('1|0|1', again.stdout)
        self.assertNotEqual(self.apply('gate-ctl.sh', 'open-after-phase18').returncode, 0)
        self.assertEqual((self.gate_open_count(), self.new_rpc()), ('0', 'false'))

    def test_sec_preapplied_without_history_passes_stage_a_and_is_recorded_by_stage_b(self):
        self.sql((MIG / '202612020001_finance_security_boundary.sql').read_text())
        self.close_gate()
        a = self.apply('stage-a-phase18.sh')
        self.assertEqual(a.returncode, 0, a.stdout + a.stderr)
        self.assertEqual(self.apply('stage-b-sec.sh', '--p18-verified').returncode, 2)
        self.sql('grant select on public.finance_published_fundamentals to authenticated')
        self.assertEqual(self.apply('stage-b-sec.sh', '--p18-verified', '--sec-preapplied').returncode, 2)
        self.sql('revoke select on public.finance_published_fundamentals from authenticated')
        b = self.apply('stage-b-sec.sh', '--p18-verified', '--sec-preapplied')
        self.assertEqual(b.returncode, 0, b.stdout + b.stderr)
        self.assertEqual(len(self.history()), 6)

    def gate_open_count(self):
        return self.sql("select count(*) from pg_proc where proname in ('finance_stage_fundamentals','finance_review_fundamentals') and has_function_privilege('service_role',oid,'EXECUTE')")

    @unittest.skipUnless(os.environ.get('FIN_REAL_CLI') == '1', 'set FIN_REAL_CLI=1 (supabase@3.5.0 must be installable or cached)')
    def test_real_cli_writes_history_after_the_files_commit(self):
        """Contract behind the stub: with the pinned CLI, the schema is committed and visible before the history row exists."""
        npx = shutil.which('npx')
        self.assertIsNotNone(npx, 'FIN_REAL_CLI=1 but npx is not on PATH')
        holder = subprocess.Popen([str(PG_BIN / 'psql'), '-XqAt', '-h', str(self.sock), '-p', str(PORT), '-U', 'postgres', '-d', 'postgres'],
                                  stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True)
        self.addCleanup(holder.kill)
        holder.stdin.write('begin; lock table supabase_migrations.schema_migrations in share row exclusive mode;\n')
        holder.stdin.flush()
        end = time.time() + 30
        while self.sql("select count(*) from pg_locks where relation='supabase_migrations.schema_migrations'::regclass and mode='ShareRowExclusiveLock' and granted") == '0':
            self.assertLess(time.time(), end, 'history lock was not taken')
            time.sleep(0.1)
        env = {'PATH': '%s:/usr/bin:/bin' % Path(npx).parent, 'HOME': str(self.tmp), 'DO_NOT_TRACK': '1', 'PGPASSWORD': SECRET,
               'npm_config_cache': os.environ.get('npm_config_cache') or str(Path.home() / '.npm'), 'npm_config_update_notifier': 'false'}
        push = subprocess.Popen([npx, '--yes', 'supabase@3.5.0', 'db', 'push', '--remote=' + self.url, '--skip-vault', '--yes', '--workdir', str(self.wd18)],
                                env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)
        self.addCleanup(lambda: push.poll() is None and os.killpg(push.pid, signal.SIGKILL))
        waiting = "select count(*) from pg_stat_activity where wait_event_type='Lock' and query ilike '%schema_migrations%' and query ilike 'insert%'"
        end = time.time() + 120
        while self.sql(waiting) == '0':
            self.assertIsNone(push.poll(), 'CLI ended before writing history: %s' % (push.stdout.read() if push.poll() is not None else ''))
            self.assertLess(time.time(), end, 'CLI never reached the history write')
            time.sleep(0.25)
        self.assertEqual((len(self.history()), self.new_rpc()), (4, 'false'))     # committed, visible, not yet recorded
        holder.stdin.write('rollback;\n'); holder.stdin.close(); holder.wait(timeout=30)
        out = push.communicate(timeout=120)[0]
        self.assertEqual(push.returncode, 0, out)
        self.assertEqual(len(self.history()), 5)


class Compatibility(unittest.TestCase):
    """FIX-16: a later migration in the repository must not break the Phase 19 suite or enter the cutover."""

    def test_a_seventh_migration_does_not_disturb_the_cutover_suite(self):
        if os.environ.get('P19_NESTED'):
            self.skipTest('already running inside the copy')
        tmp = Path(tempfile.mkdtemp(prefix='p19c-', dir='/tmp'))
        self.addCleanup(shutil.rmtree, tmp, True)
        for part in ('ops/supabase', 'supabase'):
            shutil.copytree(ROOT / part, tmp / part, ignore=shutil.ignore_patterns('__pycache__'))
        (tmp / 'supabase/migrations/209912310001_synthetic_later_feature.sql').write_text(
            'begin;\ncreate table public.synthetic_later_feature(id int);\ncommit;\n')
        tests = ['Offline']
        if (PG_BIN / 'initdb').exists():
            tests += ['Database.test_normal_stage_a_stage_b_and_acl_restore']
        r = subprocess.run([sys.executable, '-I', str(tmp / 'ops/supabase/test-phase19-cutover.py'), *tests],
                           env=dict(os.environ, P19_NESTED='1'), capture_output=True, text=True, timeout=600)
        self.assertEqual(r.returncode, 0, r.stderr[-4000:])

if __name__ == '__main__':
    unittest.main(verbosity=2)
