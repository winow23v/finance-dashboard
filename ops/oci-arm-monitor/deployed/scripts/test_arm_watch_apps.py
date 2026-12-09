"""Offline tests for the apps.failed rule of arm_watch.py: python3 -m unittest test_arm_watch_apps (run inside scripts/)."""
import unittest
from datetime import datetime, timezone

import arm_watch as w

T0 = 1_800_000_000.0


def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def payload(t, failed=None, apps=True):
    data = {'health': {'metrics': {
        'sampled_at': iso(t), 'memory_total_bytes': 100, 'memory_available_bytes': 80, 'swap_total_bytes': 0,
        'swap_used_bytes': 0, 'disk_used_percent': 20, 'load_average': [0, 0, 0], 'uptime_seconds': t - T0 + 1000},
        'oom_kills_since_boot': 0, 'external_https': {'internet_ok': True, 'providers': {}}},
        'timer': {'ActiveState': 'active'}, 'service': {'Result': 'success'}}
    if apps:
        data['apps'] = {'sampled_at': iso(t), 'failed': failed or [], 'apps': []}
    return data


def run(state, t, failed=None, apps=True):
    sample = w.parse_sample(payload(t, failed, apps), t)
    return w.step(state, {'kind': 'ok', 'sample': sample}, dict(w.DEFAULTS), now=t)


class AppsRule(unittest.TestCase):
    def test_raise_once_after_two_samples_and_recover_once(self):
        state, events = {}, []
        for i in range(8):
            failed = ['web'] if 1 <= i <= 5 else []
            events.append(run(state, T0 + 300 * i, failed))
        keys = [sorted(e) for e in events]
        self.assertEqual(keys[1], [])  # first bad sample: no alert yet
        self.assertEqual(len(keys[2]), 1)
        self.assertTrue(keys[2][0].startswith('ARM_APPS_'))
        self.assertIn('web', events[2][keys[2][0]])
        self.assertEqual(keys[3] + keys[4] + keys[5], [])  # no repeats while it stays down
        self.assertEqual(keys[6], [])  # first good sample: not recovered yet
        self.assertEqual(len(keys[7]), 1)
        self.assertIn('RECOVERED', keys[7][0])
        self.assertIn('[복구]', events[7][keys[7][0]])

    def test_single_blip_is_silent(self):
        state = {}
        out = [run(state, T0 + 300 * i, ['web'] if i == 1 else []) for i in range(5)]
        self.assertFalse(any(out))

    def test_additional_app_announced_once(self):
        state = {}
        out = [run(state, T0 + 300 * i, ['a'] if i < 4 else ['a', 'b']) for i in range(7)]
        added = [k for e in out for k in e if k.startswith('ARM_APPS_ADD_')]
        self.assertEqual(len(added), 1)

    def test_missing_or_stale_apps_report_is_ignored(self):
        state = {}
        out = [run(state, T0 + 300 * i, ['web'], apps=False) for i in range(5)]
        self.assertFalse(any(out))
        self.assertNotIn('apps', state['rules'])
        sample = w.parse_sample(dict(payload(T0 + 5000, ['web']), apps={'sampled_at': iso(T0), 'failed': ['web']}), T0 + 5000)
        self.assertIsNone(sample['apps_failed'])

    def test_hostile_values_do_not_break_parsing(self):
        for bad in ({'sampled_at': 'x', 'failed': []}, {'sampled_at': iso(T0), 'failed': 'web'}, 'oops', None):
            self.assertIsNone(w.parse_apps({'apps': bad}, T0, 900))

    def test_other_rules_unchanged(self):
        state = {}
        run(state, T0)
        self.assertEqual(state['rules']['ssh']['active'], False)


if __name__ == '__main__':
    unittest.main()
