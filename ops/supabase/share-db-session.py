#!/usr/bin/env python3
"""One-use local handoff of the caller's existing libpq environment. No secret files."""
import getpass
import json
import os
import re
from pathlib import Path
import socket
import stat
import struct
import tempfile

KEYS = {
    'PGHOST', 'PGPORT', 'PGUSER', 'PGDATABASE', 'PGPASSWORD',
    'PGPASSFILE', 'PGSSLMODE', 'PGSSLROOTCERT',
    'PGSSLCERT', 'PGSSLKEY', 'PGSSLCRL', 'PGSSLCRLDIR', 'PGCHANNELBINDING',
    'PGCONNECT_TIMEOUT', 'PGREQUIREAUTH',
}
# Settings that can silently redirect or weaken the connection (service files override PGSSLMODE; PGHOSTADDR
# overrides the host; PGOPTIONS can change session behaviour). They are never handed off.
FORBIDDEN = {'PGSERVICE', 'PGSERVICEFILE', 'PGHOSTADDR', 'PGOPTIONS', 'PGSYSCONFDIR'}
TLS_MODES = ('require', 'verify-ca', 'verify-full')


def is_socket_host(host):
    return host.startswith('/')          # safe only because validate_settings admits a single plain path or a single plain hostname


def validate_settings(settings):
    """Return a validated copy (TLS defaulted) or raise RuntimeError with a setting NAME only (never a value)."""
    if not isinstance(settings, dict):
        raise RuntimeError('settings')
    for name, value in settings.items():
        if name in FORBIDDEN:
            raise RuntimeError('forbidden-setting:' + name)
        if name not in KEYS:
            raise RuntimeError('unknown-setting:' + name)
        if not isinstance(value, str) or '\n' in value or '\0' in value:
            raise RuntimeError('invalid-value:' + name)
    for name in ('PGHOST', 'PGUSER', 'PGDATABASE'):
        if not settings.get(name):
            raise RuntimeError('missing-setting:' + name)
    for name, value in settings.items():
        if name != 'PGPASSWORD' and any(ord(c) < 32 or ord(c) == 127 for c in value):
            raise RuntimeError('invalid-value:' + name)
    host = settings['PGHOST']
    # libpq accepts comma-separated host lists (falling back from a socket to TCP), so exactly ONE host is allowed.
    if not (re.fullmatch(r'/[A-Za-z0-9._/-]{1,200}', host) and '..' not in host.split('/')) and \
            not re.fullmatch(r'[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?', host):
        raise RuntimeError('invalid-host:PGHOST')
    if 'PGPORT' in settings and not (re.fullmatch(r'[0-9]{1,5}', settings['PGPORT']) and 0 < int(settings['PGPORT']) < 65536):
        raise RuntimeError('invalid-port:PGPORT')
    if 'PGSSLMODE' in settings and settings['PGSSLMODE'] not in ('disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'):
        raise RuntimeError('tls-required' if not is_socket_host(host) else 'invalid-value:PGSSLMODE')
    checked = dict(settings)
    if not is_socket_host(checked['PGHOST']):                      # TCP: TLS is mandatory
        mode = checked.setdefault('PGSSLMODE', 'require')
        if mode not in TLS_MODES:
            raise RuntimeError('tls-required')
    return checked


def main():
    os.umask(0o077)
    forbidden = sorted(k for k in FORBIDDEN if os.environ.get(k))
    if forbidden:
        raise SystemExit('Unsupported connection setting(s) present: ' + ', '.join(forbidden) + '. Unset them; service files and overrides are not accepted.')
    settings = {key: value for key, value in os.environ.items() if key in KEYS and value}
    try:
        settings = validate_settings(settings)
    except RuntimeError as error:
        raise SystemExit('Connection settings rejected (' + str(error) + '). Set PGHOST, PGUSER, PGDATABASE (and TLS for TCP).')
    passfile = Path(settings.get('PGPASSFILE', str(Path.home() / '.pgpass')))
    if 'PGPASSWORD' not in settings and not passfile.is_file() and not settings.get('PGSERVICE'):
        settings['PGPASSWORD'] = getpass.getpass('Database password (hidden, memory only): ')
    root = Path.home() / 'finance-db-backups'
    if root.is_symlink():
        raise SystemExit('Backup root must not be a symlink.')
    root.mkdir(mode=0o700, exist_ok=True)
    if root.stat().st_uid != os.getuid() or stat.S_IMODE(root.stat().st_mode) != 0o700:
        raise SystemExit('Backup root must be owned by this user with mode 0700.')
    directory = Path(tempfile.mkdtemp(prefix='.db-session-', dir=root))
    endpoint = directory / 'socket'
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
        server.bind(str(endpoint))
        endpoint.chmod(0o600)
        server.listen(1)
        server.settimeout(1800)
        print('Local session ready; share only this socket path:', endpoint, flush=True)
        try:
            with server.accept()[0] as client:
                _, uid, _ = struct.unpack('3i', client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
                if uid != os.getuid():
                    raise PermissionError('A different local user attempted access.')
                payload = json.dumps(settings).encode()
                client.sendall(struct.pack('!I', len(payload)) + payload)
                client.shutdown(socket.SHUT_WR)
        finally:
            settings.clear()
            endpoint.unlink(missing_ok=True)
    print('One-use session handed off; no credentials were written to disk.', flush=True)


if __name__ == '__main__':
    main()
