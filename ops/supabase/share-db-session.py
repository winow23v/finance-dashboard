#!/usr/bin/env python3
"""One-use local handoff of the caller's existing libpq environment. No secret files."""
import getpass
import json
import os
from pathlib import Path
import socket
import stat
import struct
import tempfile

KEYS = {
    'PGHOST', 'PGHOSTADDR', 'PGPORT', 'PGUSER', 'PGDATABASE', 'PGPASSWORD',
    'PGPASSFILE', 'PGSERVICE', 'PGSERVICEFILE', 'PGSSLMODE', 'PGSSLROOTCERT',
    'PGSSLCERT', 'PGSSLKEY', 'PGSSLCRL', 'PGSSLCRLDIR', 'PGCHANNELBINDING',
    'PGCONNECT_TIMEOUT', 'PGOPTIONS', 'PGREQUIREAUTH',
}


def main():
    os.umask(0o077)
    settings = {key: value for key, value in os.environ.items() if key in KEYS and value}
    if not settings.get('PGSERVICE') and not all(settings.get(k) for k in ('PGHOST', 'PGUSER', 'PGDATABASE')):
        raise SystemExit('Run this in the terminal where the Session pooler variables are already set.')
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
