#!/usr/bin/python3 -I
"""AMD -> ARM finance-valkey check (stdlib only). Reads VALKEY_PASSWORD from /etc/finance-dashboard/valkey-api.env.
  default:     AUTH as finance-api + PING; writes /var/lib/finance-valkey-probe/status.json (timer, as rocky).
  --selftest:  one-off verification (no-auth refused, wrong password refused, namespace/command limits,
               SET/GET/TTL expiry on cache:selftest:*, key removed afterwards). Prints results only, never the password."""
import json, os, socket, sys, time

HOST, PORT, USER = '10.0.0.17', 6379, 'finance-api'
ENV = '/etc/finance-dashboard/valkey-api.env'
OUT = '/var/lib/finance-valkey-probe/status.json'

def password():
    for line in open(ENV, encoding='utf-8'):
        if line.startswith('VALKEY_PASSWORD='):
            return line.split('=', 1)[1].strip()
    raise RuntimeError('NO_PASSWORD')

class Conn:
    def __init__(self):
        self.sock = socket.create_connection((HOST, PORT), timeout=3)
        self.stream = self.sock.makefile('rb')
    def __call__(self, *parts):
        self.sock.sendall(b''.join([f'*{len(parts)}\r\n'.encode()] + [f'${len(str(p).encode())}\r\n{p}\r\n'.encode() for p in parts]))
        line = self.stream.readline(4096)
        kind, body = line[:1], line[1:].strip().decode()
        if kind == b'$':
            return None if int(body) < 0 else self.stream.read(int(body) + 2)[:-2].decode()
        if kind == b'-':
            return 'ERR:' + body.split(' ', 1)[0]
        return int(body) if kind == b':' else body
    def close(self):
        self.stream.close(); self.sock.close()

def probe():
    started = time.monotonic()
    status = {'checked_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'ok': False}
    try:
        c = Conn()
        auth, pong = c('AUTH', USER, password()), c('PING')
        c.close()
        status.update(ok=auth == 'OK' and pong == 'PONG', auth=auth == 'OK', ms=round((time.monotonic() - started) * 1000, 1))
    except Exception as error:
        status['error'] = type(error).__name__
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT + '.tmp', 'w') as f:
        json.dump(status, f)
    os.replace(OUT + '.tmp', OUT)
    if not status['ok']:
        print('finance-valkey probe failed: ' + json.dumps(status), file=sys.stderr)
        return 1
    return 0

def selftest():
    results = {}
    c = Conn(); results['no_auth_get'] = c('GET', 'cache:selftest:x'); c.close()
    c = Conn(); results['wrong_password'] = c('AUTH', USER, 'wrong-' + os.urandom(8).hex()); c.close()
    c = Conn(); results['default_user'] = c('AUTH', 'default', 'x'); c.close()
    c = Conn()
    results['auth'] = c('AUTH', USER, password())
    key = 'cache:selftest:' + os.urandom(4).hex()
    results['set_ex'] = c('SET', key, 'ok', 'EX', 3)
    results['get'] = c('GET', key)
    results['ttl'] = c('TTL', key)
    results['outside_namespace'] = c('SET', 'other:selftest', '1')
    for name, cmd in (('keys', ('KEYS', '*')), ('flushall', ('FLUSHALL',)), ('config_get', ('CONFIG', 'GET', 'save')), ('info', ('INFO',))):
        results[name] = str(c(*cmd))[:24]
    time.sleep(4)
    results['get_after_ttl'] = c('GET', key)
    results['del'] = c('DEL', key)
    c.close()
    print(json.dumps(results, indent=1))

if __name__ == '__main__':
    sys.exit(selftest() if sys.argv[1:] == ['--selftest'] else probe())
