#!/usr/bin/env python3
"""Offline tests: capture-db-backup.py stops before any credential handoff or DB use."""
import importlib.util
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
FILES = ['capture-db-backup.py', 'share-db-session.py', 'backup-data-manifest.sql', 'backup-inventory.sql']


def load(directory):
    spec = importlib.util.spec_from_file_location('capture_under_test', directory / 'capture-db-backup.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Preflight(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix='capture-preflight-'))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.copy = self.tmp / 'ops'
        self.copy.mkdir()
        for name in FILES:
            shutil.copy(HERE / name, self.copy / name)
        self.home = self.tmp / 'home'
        (self.home / 'finance-db-backups').mkdir(parents=True)

    def run_script(self):
        env = {'PATH': os.environ['PATH'], 'HOME': str(self.home)}
        # The socket argument is deliberately absent: reaching it would raise a different error.
        return subprocess.run([sys.executable, '-I', str(self.copy / 'capture-db-backup.py'),
                               str(self.tmp / 'no-such-session-socket')],
                              env=env, capture_output=True, text=True, timeout=30)

    def assert_stopped_early(self, result, reason, name):
        self.assertEqual(result.returncode, 2)
        self.assertIn('PREFLIGHT_FAILED stage=required-inputs reason=%s file=%s' % (reason, name), result.stderr)
        self.assertNotIn('no-such-session-socket', result.stdout + result.stderr)
        self.assertEqual(list((self.home / 'finance-db-backups').iterdir()), [])  # no backup dir, no state

    def test_intact_inputs_pass(self):
        self.assertIsNone(load(self.copy).preflight_inputs(self.copy))
        self.assertIsNone(load(HERE).preflight_inputs())

    def test_missing_inventory_stops_before_session_and_database(self):
        (self.copy / 'backup-inventory.sql').unlink()
        self.assert_stopped_early(self.run_script(), 'missing', 'backup-inventory.sql')

    def test_missing_manifest_stops_before_session_and_database(self):
        (self.copy / 'backup-data-manifest.sql').unlink()
        self.assert_stopped_early(self.run_script(), 'missing', 'backup-data-manifest.sql')

    def test_altered_inventory_stops_before_session_and_database(self):
        with (self.copy / 'backup-inventory.sql').open('a') as f:
            f.write('\n-- altered\n')
        self.assert_stopped_early(self.run_script(), 'checksum-mismatch', 'backup-inventory.sql')

    def test_no_tmp_dependency(self):
        self.assertNotIn('/tmp/', (HERE / 'capture-db-backup.py').read_text())


class SessionSettings(unittest.TestCase):
    """The hidden-session handoff must not let service files or host overrides weaken or redirect the connection."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix='capture-session-', dir='/tmp'))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.home = self.tmp / 'home'
        (self.home / 'finance-db-backups').mkdir(parents=True)
        spec = importlib.util.spec_from_file_location('share_under_test', HERE / 'share-db-session.py')
        self.share = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.share)
        self.good = {'PGHOST': 'aws-1-example.pooler.supabase.com', 'PGPORT': '5432', 'PGUSER': 'postgres.x', 'PGDATABASE': 'postgres', 'PGPASSWORD': 'pw'}

    def reject(self, settings, name):
        with self.assertRaises(RuntimeError) as ctx:
            self.share.validate_settings(settings)
        self.assertIn(name, str(ctx.exception))
        self.assertNotIn('pw', str(ctx.exception).replace(name, ''))

    def test_service_file_and_host_overrides_are_rejected(self):
        for name in ('PGSERVICE', 'PGSERVICEFILE', 'PGHOSTADDR', 'PGOPTIONS', 'PGSYSCONFDIR'):
            with self.subTest(name=name):
                self.reject(dict(self.good, **{name: 'x'}), name)

    def test_tcp_requires_tls_and_defaults_to_require(self):
        self.assertEqual(self.share.validate_settings(self.good)['PGSSLMODE'], 'require')
        for mode in ('require', 'verify-ca', 'verify-full'):
            self.assertEqual(self.share.validate_settings(dict(self.good, PGSSLMODE=mode))['PGSSLMODE'], mode)
        for mode in ('disable', 'allow', 'prefer', ''):
            with self.subTest(mode=mode):
                self.reject(dict(self.good, PGSSLMODE=mode), 'tls-required')

    def test_unix_socket_and_missing_settings(self):
        sock = dict(self.good, PGHOST='/tmp/isolated', PGSSLMODE='disable')
        self.assertEqual(self.share.validate_settings(sock)['PGSSLMODE'], 'disable')
        for name in ('PGHOST', 'PGUSER', 'PGDATABASE'):
            with self.subTest(name=name):
                bad = dict(self.good)
                bad.pop(name)
                self.reject(bad, 'missing-setting:' + name)
        self.reject(dict(self.good, PGUSER='a\nb'), 'invalid-value:PGUSER')

    def test_sender_refuses_service_file_before_any_prompt_or_socket(self):
        svc = self.tmp / 'svc.conf'
        svc.write_text('[evil]\nhost=db.example.com\nsslmode=disable\n')
        env = {'PATH': os.environ['PATH'], 'HOME': str(self.home), 'PGSERVICE': 'evil', 'PGSERVICEFILE': str(svc),
               'PGHOST': 'aws-1-example.pooler.supabase.com', 'PGUSER': 'postgres.x', 'PGDATABASE': 'postgres', 'PGSSLMODE': 'require'}
        r = subprocess.run([sys.executable, '-I', str(HERE / 'share-db-session.py')], env=env, capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn('PGSERVICE', r.stderr)
        self.assertNotIn('Local session ready', r.stdout)
        self.assertEqual([p.name for p in (self.home / 'finance-db-backups').iterdir()], [])   # no session socket directory

    def test_sender_refuses_tls_downgrade_for_tcp(self):
        env = {'PATH': os.environ['PATH'], 'HOME': str(self.home), 'PGHOST': 'aws-1-example.pooler.supabase.com',
               'PGUSER': 'postgres.x', 'PGDATABASE': 'postgres', 'PGSSLMODE': 'disable'}
        r = subprocess.run([sys.executable, '-I', str(HERE / 'share-db-session.py')], env=env, capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn('tls-required', r.stderr)

    def handoff(self, settings):
        """Serve one capture session with arbitrary settings, as a hostile or buggy sender would."""
        root = self.home / 'finance-db-backups'
        d = Path(tempfile.mkdtemp(prefix='.db-session-', dir=root))
        d.chmod(0o700)
        endpoint = d / 'socket'
        server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        server.bind(str(endpoint))
        endpoint.chmod(0o600)
        server.listen(1)

        def serve():
            conn = server.accept()[0]
            payload = json.dumps(settings).encode()
            conn.sendall(struct.pack('!I', len(payload)) + payload)
            conn.close()
        t = threading.Thread(target=serve, daemon=True)
        t.start()
        env = {'PATH': os.environ['PATH'], 'HOME': str(self.home)}
        r = subprocess.run([sys.executable, '-I', str(HERE / 'capture-db-backup.py'), str(endpoint)], env=env, capture_output=True, text=True, timeout=60)
        server.close()
        return r

    def test_capture_rejects_hostile_handoff_before_creating_a_backup(self):
        for bad in (dict(self.good, PGSERVICE='evil'), dict(self.good, PGSSLMODE='disable'), dict(self.good, PGHOSTADDR='192.0.2.9')):
            with self.subTest(bad=sorted(bad)[-1]):
                r = self.handoff(bad)
                self.assertEqual(r.returncode, 2, r.stderr)
                self.assertIn('PREFLIGHT_FAILED stage=session-settings', r.stderr)
                self.assertNotIn('pw', r.stdout + r.stderr)
                self.assertEqual([p.name for p in (self.home / 'finance-db-backups').iterdir() if p.name.startswith('phase18-2-')], [])

    def test_ambiguous_host_lists_and_ports_are_rejected(self):
        for host in ('/tmp/s,db.example.com', 'db.example.com,/tmp/s', '/tmp/a,/tmp/b', 'a.example.com,b.example.com',
                     'a.example.com,', ',a.example.com', '/tmp/s,', 'a.example.com b.example.com', 'host=evil', 'a.example.com\tb',
                     '/tmp/../etc', '', 'a.example.com:5432', '[::1]'):
            with self.subTest(host=host):
                with self.assertRaises(RuntimeError) as ctx:
                    self.share.validate_settings(dict(self.good, PGHOST=host))
                self.assertNotIn(host or 'x-none', str(ctx.exception))
        for port in ('5432,5433', '5432,', '0', '70000', 'abc', '-1', '54 32'):
            with self.subTest(port=port):
                self.reject(dict(self.good, PGPORT=port), 'PGPORT')

    def test_single_hosts_are_accepted_with_unchanged_tls_policy(self):
        self.assertEqual(self.share.validate_settings(dict(self.good, PGHOST='/tmp/iso-sock', PGSSLMODE='disable'))['PGSSLMODE'], 'disable')
        self.assertEqual(self.share.validate_settings(dict(self.good, PGSSLMODE='require'))['PGSSLMODE'], 'require')
        self.assertEqual(self.share.validate_settings(dict(self.good, PGSSLMODE='verify-full'))['PGSSLMODE'], 'verify-full')
        self.reject(dict(self.good, PGSSLMODE='disable'), 'tls-required')

    def test_capture_refuses_mixed_host_list_without_backup_or_client(self):
        calls = self.tmp / 'client-calls'
        stubs = self.tmp / 'stubs'
        stubs.mkdir()
        for tool in ('psql', 'pg_dump'):
            (stubs / tool).write_text('#!/bin/sh\necho called >>%s\nexit 1\n' % calls)
            (stubs / tool).chmod(0o700)
        os.environ['PATH'], old = '%s:%s' % (stubs, os.environ['PATH']), os.environ['PATH']
        self.addCleanup(os.environ.__setitem__, 'PATH', old)
        for host in ('/tmp/s,db.example.com', 'db.example.com,/tmp/s'):
            r = self.handoff(dict(self.good, PGHOST=host, PGSSLMODE='disable'))
            self.assertEqual(r.returncode, 2, r.stderr)
            self.assertIn('PREFLIGHT_FAILED stage=session-settings', r.stderr)
            self.assertNotIn('db.example.com', r.stdout + r.stderr)
        self.assertFalse(calls.exists())
        self.assertEqual([p.name for p in (self.home / 'finance-db-backups').iterdir() if p.name.startswith('phase18-2-')], [])


class OneUseHandoff(unittest.TestCase):
    """The local session socket is private, serves exactly one same-user receiver and is removed afterwards (dummy values)."""
    def test_private_socket_is_served_once_and_removed(self):
        home = Path(tempfile.mkdtemp(prefix='ho', dir='/tmp'))           # short: AF_UNIX path length
        self.addCleanup(shutil.rmtree, home, True)
        env = {'PATH': os.environ['PATH'], 'HOME': str(home), 'PGHOST': '/tmp/s', 'PGUSER': 'u', 'PGDATABASE': 'postgres',
               'PGPASSWORD': 'dummy-handoff-value'}
        sender = subprocess.Popen([sys.executable, '-I', str(HERE / 'share-db-session.py')], env=env, stdout=subprocess.PIPE,
                                  stderr=subprocess.STDOUT, text=True)
        self.addCleanup(lambda: (sender.poll() is None and sender.kill(), sender.stdout.close()))
        first = sender.stdout.readline()
        self.assertIn('socket path:', first)
        endpoint = Path(first.split('socket path:', 1)[1].strip())
        self.assertEqual((endpoint.parent.stat().st_mode & 0o777, endpoint.stat().st_mode & 0o777), (0o700, 0o600))
        receive = ('import importlib.util,sys\n'
                   's=importlib.util.spec_from_file_location("c",sys.argv[1]);c=importlib.util.module_from_spec(s);s.loader.exec_module(c)\n'
                   'print(sorted(c.receive_session(sys.argv[2])))')
        argv = [sys.executable, '-I', '-c', receive, str(HERE / 'capture-db-backup.py'), str(endpoint)]
        got = subprocess.run(argv, env={'PATH': env['PATH'], 'HOME': str(home)}, capture_output=True, text=True, timeout=30)
        self.assertEqual(got.returncode, 0, got.stderr)
        self.assertIn('PGPASSWORD', got.stdout)
        rest = sender.communicate(timeout=30)[0]
        self.assertEqual(sender.returncode, 0, rest)
        self.assertNotIn('dummy-handoff-value', first + rest + got.stdout)
        self.assertFalse(endpoint.exists())
        again = subprocess.run(argv, env={'PATH': env['PATH'], 'HOME': str(home)}, capture_output=True, text=True, timeout=30)
        self.assertNotEqual(again.returncode, 0)


if __name__ == '__main__':
    unittest.main(verbosity=2)
