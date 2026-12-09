#!/usr/bin/python3.12 -I
"""Writes /var/lib/finance-worker/health/apps.json: state of every Quadlet program of the `apprun` account. Runs as root from a timer.
Bounded output; never includes environment, image credentials or log text."""
import json, os, pwd, subprocess, time
from pathlib import Path

QUADLETS = Path('/var/lib/apprun/.config/containers/systemd')
OUT = Path('/var/lib/finance-worker/health/apps.json')

def user_systemctl(*args):
    uid = pwd.getpwnam('apprun').pw_uid
    return subprocess.run(['/usr/sbin/runuser', '-u', 'apprun', '--', '/usr/bin/env', f'XDG_RUNTIME_DIR=/run/user/{uid}', '/usr/bin/systemctl', '--user', '--no-pager', *args],
        capture_output=True, text=True, timeout=10, cwd='/').stdout

apps = []
for path in sorted(QUADLETS.glob('*.container'))[:50]:
    name = path.stem
    props = dict(line.split('=', 1) for line in user_systemctl('show', name + '.service', '-p', 'ActiveState', '-p', 'SubState', '-p', 'Result',
        '-p', 'NRestarts', '-p', 'ActiveEnterTimestamp').splitlines() if '=' in line)
    apps.append({'name': name, 'active': props.get('ActiveState'), 'sub': props.get('SubState'), 'result': props.get('Result'),
        'restarts': int(props.get('NRestarts') or 0), 'since': props.get('ActiveEnterTimestamp')})
disk = os.statvfs('/var/lib/apprun')
data = {'schema_version': 1, 'sampled_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'apps': apps,
        'failed': [a['name'] for a in apps if a['active'] == 'failed' or a['result'] in ('oom-kill', 'start-limit-hit') or a['restarts'] >= 3
        or (a['sub'] == 'auto-restart' and a['result'] != 'success')],
        'apprun_disk_free_percent': round(100 * disk.f_bavail / disk.f_blocks, 1)}
OUT.parent.mkdir(parents=True, exist_ok=True)
tmp = OUT.with_suffix('.tmp')
tmp.write_text(json.dumps(data))
os.chmod(tmp, 0o644)
os.replace(tmp, OUT)
