"""Local checks for the account-separation patches (single user). Run: python3 -m unittest test_isolation
Multi-account behaviour is checked by multiuser-check.sh on a throw-away host, never on the production monitor."""
import os
import sqlite3
import stat
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.append(str(HERE.parent / 'deployed' / 'scripts'))  # unchanged modules (arm_watch, ...)
import arm_watchdog  # noqa: E402
import monitor_common  # noqa: E402
import notification_queue as q  # noqa: E402


def mode(path):
    return stat.S_IMODE(os.stat(path).st_mode)


class Isolation(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.old_env = os.environ.pop('OCIMON_QUEUE_DIR', None)
        self.old_umask = os.umask(0o022)

    def tearDown(self):
        os.umask(self.old_umask)
        os.environ.pop('OCIMON_QUEUE_DIR', None)
        if self.old_env is not None:
            os.environ['OCIMON_QUEUE_DIR'] = self.old_env
        self.tmp.cleanup()

    def test_default_location_and_mode_unchanged(self):
        self.assertTrue(q.enqueue('K1', 'hello', root=self.root))
        self.assertEqual(mode(self.root / 'notifications.db'), 0o600)
        self.assertEqual(q.pending(root=self.root), [(1, 'K1', 'hello')])

    def test_shared_dir_is_group_writable_and_isolated_from_root(self):
        shared = self.root / 'queue'
        shared.mkdir()
        os.environ['OCIMON_QUEUE_DIR'] = str(shared)
        self.assertTrue(q.enqueue('K1', 'hello', root=self.root))
        self.assertFalse((self.root / 'notifications.db').exists())
        self.assertEqual(mode(shared / 'notifications.db'), 0o660)
        self.assertEqual(q.pending(root=self.root), [(1, 'K1', 'hello')])
        self.assertFalse(q.enqueue('K1', 'duplicate', root=self.root))  # idempotent key

    def test_watchdog_reads_shared_queue_read_only(self):
        shared = self.root / 'queue'
        shared.mkdir()
        os.environ['OCIMON_QUEUE_DIR'] = str(shared)
        q.enqueue('K1', 'hello', root=self.root)
        age = arm_watchdog.oldest_pending(self.root, time.time() + 120)
        self.assertIsNotNone(age)
        self.assertGreaterEqual(age, 100)
        # watchdog opens mode=ro: it must not be able to write
        uri = (shared / 'notifications.db').resolve().as_uri() + '?mode=ro'
        with self.assertRaises(sqlite3.OperationalError):
            sqlite3.connect(uri, uri=True).execute("DELETE FROM notifications")

    def test_atomic_json_modes(self):
        monitor_common.atomic_json(self.root / 'a.json', {'x': 1})
        monitor_common.atomic_json(self.root / 'b.json', {'x': 1}, mode=0o660)
        self.assertEqual(mode(self.root / 'a.json'), 0o600)
        self.assertEqual(mode(self.root / 'b.json'), 0o660)
        self.assertEqual(monitor_common.read_json(self.root / 'b.json'), {'x': 1})

    def test_ntfy_sender_follows_env(self):
        os.environ['OCIMON_QUEUE_DIR'] = str(self.root)
        import importlib
        import ntfy_sender
        importlib.reload(ntfy_sender)
        self.assertEqual(ntfy_sender.DB, self.root / 'notifications.db')
        os.environ.pop('OCIMON_QUEUE_DIR')
        importlib.reload(ntfy_sender)
        self.assertEqual(ntfy_sender.DB, HERE / 'notifications.db')


if __name__ == '__main__':
    unittest.main()
