"""Five-minute ARM guest watch on the AMD. Separate from the hourly cost monitor; makes no OCI calls."""
import argparse
import fcntl
import hashlib
import json
import math
import os
import subprocess
import time
from datetime import datetime
from pathlib import Path

from monitor_common import atomic_json, read_json
from notification_queue import enqueue

ROOT = Path(__file__).resolve().parent
KEY_DIR = Path('/etc/oci-arm-monitor/arm-ssh')
TARGET = 'finmon@10.0.0.17'
STATE_NAME = 'arm-watch-state.json'
WATCHDOG_STATE_NAME = 'arm-watchdog-state.json'
WATCHDOG_STALE_SECONDS = 3600
# name: (minimum, maximum)
LIMITS = {
    'cpu_percent': (1, 100), 'ram_percent': (1, 100), 'swap_percent': (1, 100),
    'sustain_seconds': (0, 86400), 'disk_warn_percent': (1, 100), 'disk_critical_percent': (1, 100),
    'ssh_failures': (1, 100), 'stale_seconds': (300, 86400), 'https_failures': (1, 100),
    'recovery_samples': (1, 100), 'max_sample_gap_seconds': (300, 3600), 'disk_hysteresis_percent': (0, 20),
    'apps_failures': (1, 100),
}
DEFAULTS = {
    'cpu_percent': 85, 'ram_percent': 85, 'swap_percent': 50, 'sustain_seconds': 900,
    'disk_warn_percent': 80, 'disk_critical_percent': 90, 'ssh_failures': 3, 'stale_seconds': 900,
    'https_failures': 3, 'recovery_samples': 2, 'max_sample_gap_seconds': 660, 'disk_hysteresis_percent': 2,
    'apps_failures': 2,
}
APPS_STALE_SECONDS = 900  # an apps report older than this is ignored, not treated as a failure
TITLES = {
    'ssh': 'SSH 감시 연결 실패', 'stale': '성능 지표 수집 중단', 'cpu': 'CPU 사용률 지속 초과',
    'ram': 'RAM 사용률 지속 초과', 'swap': 'Swap 사용률 지속 초과', 'https': '외부 HTTPS 연결 실패(중립 대상 전부)',
    'watchdog': '감시 점검기(arm_watchdog) 실행 지연', 'apps': '컨테이너 앱 장애',
}


def load_config(path):
    """Return (config, error marker). Any invalid file falls back to all defaults."""
    try:
        raw = Path(path).read_bytes()
    except FileNotFoundError:
        return dict(DEFAULTS), 'missing'
    try:
        data = json.loads(raw)
        assert isinstance(data, dict) and set(data) <= set(LIMITS)
        config = dict(DEFAULTS, **data)
        for name, (low, high) in LIMITS.items():
            assert type(config[name]) in (int, float) and low <= config[name] <= high
        assert config['disk_warn_percent'] <= config['disk_critical_percent']
        return config, None
    except (ValueError, AssertionError):
        return dict(DEFAULTS), hashlib.sha256(raw).hexdigest()[:12]


def number(value, low=0, high=2**63):
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
        raise ValueError('number out of range')
    return value


def parse_sample(payload, now, apps_stale=APPS_STALE_SECONDS):
    """Validate the exporter output. Everything from the ARM is untrusted input."""
    health = payload['health']
    metrics = health['metrics']
    sampled = datetime.fromisoformat(metrics['sampled_at']).timestamp()
    if sampled > now + 300:
        raise ValueError('sample from the future')
    total = number(metrics['memory_total_bytes'], 1)
    swap_total = number(metrics['swap_total_bytes'])
    counters = metrics.get('cpu_counters') or {}
    external = health.get('external_https') or {}
    internet = external.get('internet_ok')
    return {
        'sampled': sampled,
        'ram': 100 * (total - number(metrics['memory_available_bytes'], 0, total)) / total,
        'swap': 100 * number(metrics['swap_used_bytes'], 0, swap_total) / swap_total if swap_total else 0,
        'swap_used_bytes': metrics['swap_used_bytes'],
        'disk': number(metrics['disk_used_percent'], 0, 100),
        'load': [number(value) for value in metrics['load_average'][:3]],
        'uptime': number(metrics['uptime_seconds']),
        'oom': None if health.get('oom_kills_since_boot') is None else number(health['oom_kills_since_boot']),
        'cpu_total': number(counters['total']) if counters else None,
        'cpu_idle': number(counters['idle']) if counters else None,
        'internet_ok': internet if type(internet) is bool else None,
        'providers_unreachable': sorted(str(name)[:60] for name, ok in (external.get('providers') or {}).items() if ok is not True)[:10],
        'apps_failed': parse_apps(payload, now, apps_stale),
        'timer_state': str(payload.get('timer', {}).get('ActiveState'))[:20],
        'service_result': str(payload.get('service', {}).get('Result'))[:20],
    }


def parse_apps(payload, now, stale_seconds):
    """Names of failed container apps, or None when the exporter has no fresh apps report (rule is then skipped)."""
    apps = payload.get('apps')
    if not isinstance(apps, dict):
        return None
    try:
        sampled = datetime.fromisoformat(str(apps['sampled_at']).replace('Z', '+00:00')).timestamp()
        failed = apps['failed']
        assert isinstance(failed, list) and now - sampled < stale_seconds and sampled <= now + 300
    except (KeyError, ValueError, AssertionError):
        return None
    return sorted({str(name)[:40] for name in failed})[:20]


def collect(now, *, key_dir=KEY_DIR, run=subprocess.run, apps_stale=APPS_STALE_SECONDS):
    command = ['ssh', '-F', '/dev/null', '-i', str(Path(key_dir) / 'id_ed25519'), '-T']
    for option in ('IdentitiesOnly=yes', 'IdentityAgent=none', 'BatchMode=yes', 'StrictHostKeyChecking=yes',
                   'UserKnownHostsFile=' + str(Path(key_dir) / 'known_hosts'), 'GlobalKnownHostsFile=/dev/null',
                   'UpdateHostKeys=no', 'ConnectTimeout=5', 'ConnectionAttempts=1', 'ForwardAgent=no',
                   'ClearAllForwardings=yes', 'ServerAliveInterval=5', 'ServerAliveCountMax=2'):
        command += ['-o', option]
    try:
        done = run(command + [TARGET], capture_output=True, timeout=30, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {'kind': 'ssh_failed', 'reason': 'TIMEOUT'}
    if done.returncode == 255:
        return {'kind': 'ssh_failed', 'reason': 'SSH_ERROR'}
    try:
        if done.returncode != 0 or len(done.stdout) > 65536:
            raise ValueError('exporter failed')
        return {'kind': 'ok', 'sample': parse_sample(json.loads(done.stdout), now, apps_stale)}
    except (ValueError, KeyError, TypeError, AttributeError):
        return {'kind': 'no_data', 'reason': 'EXPORT_INVALID'}


def update(state, events, name, bad, *, now, raise_after, recover_after, detail):
    """Count based transition. Raise once per incident, recover once."""
    rule = state['rules'].setdefault(name, {'active': False, 'bad': 0, 'good': 0, 'since': None})
    if bad:
        rule['good'] = 0
        rule['bad'] += 1
        rule['since'] = rule['since'] or int(now)
        if not rule['active'] and rule['bad'] >= raise_after:
            rule['active'] = True
            level = '심각' if name in ('ssh', 'https', 'apps', 'wd_timer', 'wd_delay') else '주의'
            events[f"ARM_{name.upper()}_{rule['since']}"] = f"[{level}] ARM {TITLES[name]}: {detail}"
    else:
        rule['bad'] = 0
        if not rule['active']:
            rule['since'] = None
            return
        rule['good'] += 1
        if rule['good'] >= recover_after:
            events[f"ARM_{name.upper()}_RECOVERED_{rule['since']}"] = f"[복구] ARM {TITLES[name]} 해소: {detail}"
            rule.update(active=False, good=0, since=None)


def sustained(state, events, name, value, threshold, *, config, sampled, gap):
    rule = state['rules'].setdefault(name, {'active': False, 'bad': 0, 'good': 0, 'since': None})
    if gap and not rule['active']:
        rule.update(bad=0, since=None)
    if value is None:
        return
    bad = value >= threshold
    held = bad and rule['since'] is not None and sampled - rule['since'] >= config['sustain_seconds']
    immediate = bad and config['sustain_seconds'] == 0
    update(state, events, name, bad, now=sampled, raise_after=1 if held or immediate else float('inf'),
           recover_after=config['recovery_samples'],
           detail=f"{value:.1f}% (임계 {threshold}%, 지속 {int(config['sustain_seconds'] / 60)}분)")


def migrate_disk(rules):
    """Convert the earlier two-rule shape. 'warned' records whether a warn message was really sent."""
    if 'disk' in rules:
        rules.pop('disk_warn', None)
        rules.pop('disk_critical', None)
        return rules['disk']
    warn, critical = rules.pop('disk_warn', None) or {}, rules.pop('disk_critical', None) or {}
    level = 2 if critical.get('active') else 1 if warn.get('active') else 0
    # The old code dropped the warn message when both thresholds were crossed in one sample.
    warned = bool(warn.get('active')) and not (critical.get('active') and warn.get('since') == critical.get('since'))
    rules['disk'] = {'active': level > 0, 'level': level, 'good': 0, 'peak': 0,
                     'warn_since': warn.get('since') if warned else None, 'critical_since': critical.get('since')}
    return rules['disk']


def disk_step(state, events, value, *, config, sampled):
    """One incident with levels 0/1/2. A recovery is sent only for a level that was announced."""
    rule = state['rules'].get('disk') or migrate_disk(state['rules'])
    warn, critical, margin = (config[key] for key in ('disk_warn_percent', 'disk_critical_percent', 'disk_hysteresis_percent'))
    level, now = rule['level'], int(sampled)
    raised = 2 if value >= critical else 1 if value >= warn else 0
    if raised > level:
        label = '심각' if raised == 2 else '주의'
        key = 'critical' if raised == 2 else 'warn'
        events[f"ARM_DISK_{key.upper()}_{now}"] = f"[{label}] ARM 디스크 사용률 {label}: {value:.1f}% (임계 {critical if raised == 2 else warn}%)"
        rule.update(active=True, level=raised, good=0, peak=0)
        rule[key + '_since'] = now
        return
    # Falling needs to clear the threshold by the margin on consecutive samples.
    held = 2 if value >= critical - margin else 1 if value >= warn - margin else 0
    if held >= level:
        rule.update(good=0, peak=0)
        return
    rule['good'] += 1
    rule['peak'] = max(rule['peak'], held)
    if rule['good'] < config['recovery_samples']:
        return
    target = rule['peak']
    detail = f"{value:.1f}%"
    if level == 2:
        suffix = f"; 주의 단계(임계 {warn}%)는 지속" if target == 1 else ''
        events[f"ARM_DISK_CRITICAL_RECOVERED_{rule['critical_since']}"] = f"[{'완화' if target else '복구'}] ARM 디스크 심각 해소: {detail}{suffix}"
        if target == 1 and rule['warn_since'] is None:
            # The message above is what announces the remaining warn level.
            rule['warn_since'] = now
        rule['critical_since'] = None
    if target == 0 and rule['warn_since'] is not None:
        events[f"ARM_DISK_WARN_RECOVERED_{rule['warn_since']}"] = f"[복구] ARM 디스크 주의 해소: {detail}"
        rule['warn_since'] = None
    rule.update(active=target > 0, level=target, good=0, peak=0)


def step(state, observation, config, *, now, lifecycle=None):
    """Pure transition: mutate state and return {event_key: message}."""
    events = {}
    state.setdefault('rules', {})
    if state['rules']:
        migrate_disk(state['rules'])
    state.setdefault('last_fresh', now)
    recover = config['recovery_samples']
    state['last_observation'] = {'at': now, 'kind': observation['kind'], 'reason': observation.get('reason')}
    collected = observation.get('sample')
    if observation['kind'] == 'ok' and collected and now - collected['sampled'] < config['stale_seconds']:
        state['last_success_at'] = now
        state['consecutive_failures'] = 0
    else:
        state['consecutive_failures'] = state.get('consecutive_failures', 0) + 1
    if observation['kind'] == 'ssh_failed':
        # One outage is one incident: freeze stale and metric rules while SSH is down.
        update(state, events, 'ssh', True, now=now, raise_after=config['ssh_failures'], recover_after=recover,
               detail=f"{config['ssh_failures']}회 연속, 사유 {observation['reason']}, OCI 상태 {lifecycle or '미확인'}")
        return events
    update(state, events, 'ssh', False, now=now, raise_after=config['ssh_failures'], recover_after=recover,
           detail='연결 정상')
    sample = observation.get('sample')
    previous = state.get('previous')
    new = bool(sample) and (not previous or sample['sampled'] > previous['sampled'])
    if sample:
        state['last_fresh'] = max(state['last_fresh'] if previous else sample['sampled'], sample['sampled'])
    age = max(0, now - state['last_fresh'])
    stale = age >= config['stale_seconds']
    if stale or new:
        update(state, events, 'stale', stale, now=now, raise_after=1, recover_after=recover,
               detail=f"마지막 표본 {int(age // 60)}분 전, health timer {sample['timer_state'] if sample else '미확인'}")
    if not new or stale:
        return events
    gap = bool(previous) and sample['sampled'] - previous['sampled'] > config['max_sample_gap_seconds']
    cpu = None
    rebooted = bool(previous) and sample['uptime'] < previous['uptime']
    if previous and not rebooted and not gap and sample['cpu_total'] is not None and previous.get('cpu_total') is not None:
        total = sample['cpu_total'] - previous['cpu_total']
        if total > 0:
            cpu = max(0.0, min(100.0, 100 * (total - (sample['cpu_idle'] - previous['cpu_idle'])) / total))
    for name, value in (('cpu', cpu), ('ram', sample['ram']), ('swap', sample['swap'])):
        sustained(state, events, name, value, config[name + '_percent'], config=config,
                  sampled=sample['sampled'], gap=gap)
    disk_step(state, events, sample['disk'], config=config, sampled=sample['sampled'])
    if sample['oom'] is not None and previous and previous.get('oom') is not None:
        baseline = 0 if rebooted else previous['oom']
        if sample['oom'] > baseline:
            events[f"ARM_OOM_{int(sample['sampled'])}"] = f"[심각] ARM OOM kill 신규 {int(sample['oom'] - baseline)}건"
    if sample['internet_ok'] is not None:
        update(state, events, 'https', not sample['internet_ok'], now=sample['sampled'],
               raise_after=config['https_failures'], recover_after=recover,
               detail=f"{config['https_failures']}회 연속" if not sample['internet_ok'] else '연결 정상')
    if sample.get('apps_failed') is not None:
        failed = sample['apps_failed']
        rule = state['rules'].setdefault('apps', {'active': False, 'bad': 0, 'good': 0, 'since': None})
        known = set(rule.get('names', []))
        update(state, events, 'apps', bool(failed), now=sample['sampled'], raise_after=config['apps_failures'],
               recover_after=recover, detail=', '.join(failed) if failed else '모든 앱 정상')
        rule = state['rules']['apps']
        if rule['active'] and failed:
            added = [name for name in failed if name not in known]
            # Announced at raise time; later additions get one message per sample, at most one.
            if known and added:
                events[f"ARM_APPS_ADD_{int(sample['sampled'])}"] = f"[심각] ARM 컨테이너 앱 장애 추가: {', '.join(added)}"
            rule['names'] = failed
        elif not rule['active']:
            rule.pop('names', None)
    state['previous'] = dict(sample, cpu_interval_percent=cpu,
                             oom=sample['oom'] if sample['oom'] is not None else (previous or {}).get('oom'))
    return events


def run(root=ROOT, *, collector=collect, queue=None, now=None, prefix=''):
    root = Path(root)
    now = time.time() if now is None else now
    queue = queue or (lambda key, message: enqueue(key, message, root=root))
    # Own lock file: sharing operations.lock would make the cost monitor skip runs.
    with (root / 'arm-watch.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return None
        path = root / STATE_NAME
        try:
            state = read_json(path)
            assert isinstance(state, dict)
        except (OSError, ValueError, AssertionError):
            state = {}
        config, error = load_config(root / 'arm_watch.json')
        try:
            lifecycle = read_json(root / 'operations-observation.json')['inventory']['targets']['arm']['lifecycle_state']
        except (OSError, ValueError, KeyError, TypeError):
            lifecycle = None
        events = step(state, collector(now), config, now=now, lifecycle=lifecycle)
        # Cheap return check: the watchdog watches this unit, this unit watches the watchdog's age.
        try:
            checked = number(read_json(root / WATCHDOG_STATE_NAME)['checked_at'])
        except (OSError, ValueError, KeyError, TypeError):
            checked = None
        if checked is not None:
            age = max(0, now - checked)
            update(state, events, 'watchdog', age > WATCHDOG_STALE_SECONDS, now=now, raise_after=1,
                   recover_after=1, detail=f"마지막 점검 {int(age // 60)}분 전")
        if error:
            events[f'ARM_CONFIG_INVALID_{error}'] = '[주의] ARM 감시 설정 파일이 없거나 잘못되어 기본 임계값 사용'
        pending = state.setdefault('outbox', {})
        pending.update(events)
        # Persist before delivery so a queue failure cannot lose a transition.
        atomic_json(path, state)
        for key, message in list(pending.items()):
            queue(key, prefix + message)
            del pending[key]
            atomic_json(path, state)
        return events


if __name__ == '__main__':
    os.umask(0o077)
    argparse.ArgumentParser(description=__doc__).parse_args()
    events = run()
    state = read_json(ROOT / STATE_NAME)
    print(json.dumps({'observation': state.get('last_observation'), 'new_events': sorted(events or {}),
                      'active': sorted(k for k, v in state.get('rules', {}).items() if v['active'])}))
