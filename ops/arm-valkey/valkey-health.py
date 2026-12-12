#!/usr/bin/python3.12 -I
"""Writes /var/lib/finance-worker/health/valkey.json from INFO (monitor ACL user). Runs as root from a timer.
Counters only: never keys, values, passwords or client addresses."""
import json, os, socket, time
from pathlib import Path

OUT = Path('/var/lib/finance-worker/health/valkey.json')
PASS = Path('/etc/apps/finance-valkey/monitor.pass')
WANT = ('valkey_version', 'uptime_in_seconds', 'connected_clients', 'used_memory', 'maxmemory', 'maxmemory_policy',
        'keyspace_hits', 'keyspace_misses', 'evicted_keys', 'expired_keys', 'total_commands_processed', 'instantaneous_ops_per_sec',
        'rdb_bgsave_in_progress', 'aof_enabled', 'rejected_connections')

def command(sock, *parts):
    sock.sendall(b''.join([f'*{len(parts)}\r\n'.encode()] + [f'${len(p.encode())}\r\n{p}\r\n'.encode() for p in parts]))

def reply(stream):
    line = stream.readline(4096)
    if line[:1] == b'$':
        size = int(line[1:])
        return None if size < 0 else stream.read(size + 2)[:-2].decode()
    if line[:1] == b'-':
        raise RuntimeError(line[1:].split(b' ', 1)[0].decode())
    return line[1:].strip().decode()

data = {'schema_version': 1, 'sampled_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'reachable': False}
try:
    with socket.create_connection(('10.0.0.17', 6379), timeout=3) as sock, sock.makefile('rb') as stream:
        command(sock, 'AUTH', 'monitor', PASS.read_text().strip()); reply(stream)
        command(sock, 'INFO', 'all'); info = reply(stream)
        command(sock, 'DBSIZE'); keys = int(reply(stream))
    fields = dict(line.split(':', 1) for line in info.splitlines() if ':' in line and not line.startswith('#'))
    values = {k: (int(fields[k]) if fields.get(k, '').isdigit() else fields.get(k)) for k in WANT}
    hits, misses = values['keyspace_hits'] or 0, values['keyspace_misses'] or 0
    data.update(reachable=True, keys=keys, **values,
        memory_percent=round(100 * values['used_memory'] / values['maxmemory'], 1) if values['maxmemory'] else None,
        hit_ratio=round(hits / (hits + misses), 4) if hits + misses else None)
except Exception as error:  # report the category only
    data['error'] = type(error).__name__ if not isinstance(error, RuntimeError) else str(error)[:32]
OUT.parent.mkdir(parents=True, exist_ok=True)
tmp = OUT.with_suffix('.tmp')
tmp.write_text(json.dumps(data))
os.chmod(tmp, 0o644)
os.replace(tmp, OUT)
