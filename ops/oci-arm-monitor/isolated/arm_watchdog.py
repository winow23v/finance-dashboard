"""Check that the ARM watch itself is running and that alerts are leaving. Read-only; no OCI or ARM calls."""
import fcntl
import json
import os
import sqlite3
import subprocess
import time
from contextlib import closing
from datetime import datetime
from pathlib import Path

import arm_watch
from monitor_common import atomic_json, read_json
from notification_queue import enqueue, queue_dir

ROOT = Path(__file__).resolve().parent
DELAY_SECONDS = 900        # three missed five-minute runs
QUEUE_SECONDS = 1800       # oldest unsent notification
arm_watch.TITLES.update({
    'wd_timer': 'ARM 감시 타이머 비활성', 'wd_delay': 'ARM 감시 실행 지연', 'wd_service': 'ARM 감시 서비스 오류',
    'wd_queue': '알림 큐 정체', 'wd_notify': '알림 발송 타이머 비활성',
})


def unit_properties(unit, *names):
    command = ['systemctl', '--no-pager', 'show', unit] + [f'--property={name}' for name in names]
    try:
        done = subprocess.run(command, capture_output=True, text=True, timeout=5, check=True)
    except (OSError, subprocess.SubprocessError):
        return {}
    return dict(line.split('=', 1) for line in done.stdout.splitlines() if '=' in line)


def oldest_pending(root, now):
    """Age in seconds of the oldest PENDING row, 0 when empty, None when the queue cannot be read."""
    uri = (queue_dir(root) / 'notifications.db').resolve().as_uri() + '?mode=ro'
    try:
        with closing(sqlite3.connect(uri, uri=True, timeout=2)) as db:
            created = db.execute("SELECT MIN(created_at) FROM notifications WHERE status = 'PENDING'").fetchone()[0]
        return 0 if created is None else max(0, now - datetime.fromisoformat(created).timestamp())
    except (sqlite3.Error, ValueError, TypeError):
        return None


def observe(root, now, *, units=unit_properties):
    try:
        last = read_json(Path(root) / arm_watch.STATE_NAME)['last_observation']['at']
        age = max(0, now - arm_watch.number(last))
    except (OSError, ValueError, KeyError, TypeError):
        age = None
    return {
        'timer': units('oci-arm-guest.timer', 'ActiveState', 'UnitFileState'),
        'notify': units('oci-arm-notify.timer', 'ActiveState'),
        'service': units('oci-arm-guest.service', 'Result'),
        'observation_age': age,
        'pending_age': oldest_pending(root, now),
    }


def step(state, seen, *, now):
    events = {}
    state.setdefault('rules', {})
    timer, age, pending = seen['timer'], seen['observation_age'], seen['pending_age']
    checks = (
        ('wd_timer', (timer.get('ActiveState'), timer.get('UnitFileState')) != ('active', 'enabled'),
         f"ActiveState={timer.get('ActiveState', '미확인')}, UnitFileState={timer.get('UnitFileState', '미확인')}"),
        ('wd_delay', age is None or age > DELAY_SECONDS,
         '상태 파일 없음 또는 손상' if age is None else f'마지막 실행 {int(age // 60)}분 전'),
        ('wd_service', seen['service'].get('Result') != 'success', f"Result={seen['service'].get('Result', '미확인')}"),
        ('wd_notify', seen['notify'].get('ActiveState') != 'active', f"ActiveState={seen['notify'].get('ActiveState', '미확인')}"),
        ('wd_queue', pending is None or pending > QUEUE_SECONDS,
         '큐 판독 실패' if pending is None else f'가장 오래된 미발송 {int(pending // 60)}분'),
    )
    for name, bad, detail in checks:
        # Two consecutive checks both ways: a single run in progress or a reboot is not an incident.
        arm_watch.update(state, events, name, bad, now=now, raise_after=2, recover_after=2, detail=detail)
    return events


def run(root=ROOT, *, now=None, units=unit_properties, queue=None, prefix=''):
    root = Path(root)
    now = time.time() if now is None else now
    queue = queue or (lambda key, message: enqueue(key, message, root=root))
    with (root / 'arm-watchdog.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return None
        path = root / arm_watch.WATCHDOG_STATE_NAME
        try:
            state = read_json(path)
            assert isinstance(state, dict)
        except (OSError, ValueError, AssertionError):
            state = {}
        seen = observe(root, now, units=units)
        events = step(state, seen, now=now)
        state.update(checked_at=now, seen=seen)
        pending = state.setdefault('outbox', {})
        pending.update(events)
        atomic_json(path, state)
        # A broken queue must not stop the state file from recording what was seen.
        for key, message in list(pending.items()):
            try:
                queue(key, prefix + message)
            except (OSError, sqlite3.Error):
                break
            del pending[key]
            atomic_json(path, state)
        return events


if __name__ == '__main__':
    os.umask(0o077)
    events = run()
    state = read_json(ROOT / arm_watch.WATCHDOG_STATE_NAME)
    print(json.dumps({'new_events': sorted(events or {}), 'seen': state.get('seen'),
                      'active': sorted(k for k, v in state.get('rules', {}).items() if v['active'])}))
