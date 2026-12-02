#!/usr/bin/env python3
"""Offline tests: capture-db-backup.py stops before any credential handoff or DB use."""
import importlib.util
import os
import shutil
import subprocess
import sys
import tempfile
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


if __name__ == '__main__':
    unittest.main(verbosity=2)
