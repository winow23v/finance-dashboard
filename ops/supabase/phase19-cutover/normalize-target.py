#!/usr/bin/env python3
"""Strict allowlist parser for the cutover connection URL (never prints the input).

Output (one line): MODE|HOST|PORT|LOGIN_USER|DBNAME|SSLMODE|EXPECTED_DB_ROLE   Exit 0.
LOGIN_USER is what the client authenticates as (pooler: postgres.<ref>); EXPECTED_DB_ROLE is the PostgreSQL role current_user/session_user
must report. The role is fixed by the validated form, never derived by stripping text after a dot.
Rejection: prints only `REJECT:<code>` to stderr, exit 3.

Accepted forms (everything else fails closed):
  production  postgresql://postgres[.<ref>]@<host>.pooler.supabase.com|<host>.supabase.co[:5432]/postgres?sslmode=require|verify-full
  isolated    postgresql://<user>@localhost[:port]/<db>?host=/<owned socket dir>[&sslmode=disable]
No password, no other query parameter, no duplicate or percent-encoded parameter names.
"""
import os
import re
import sys
import urllib.parse as up

ALLOWED_SSL_PROD = ('require', 'verify-full')


def reject(code):
    sys.stderr.write('REJECT:%s\n' % code)
    sys.exit(3)


def parse(url):
    if not isinstance(url, str) or not 0 < len(url) <= 512:
        reject('length')
    if not re.fullmatch(r'[A-Za-z0-9:/?&=%@._~-]+', url):
        reject('charset')
    m = re.fullmatch(r'(postgresql|postgres)://([^/?#]*)(/[^?#]*)?(\?[^#]*)?', url)
    if not m:
        reject('shape')
    authority, path, query = m.group(2), m.group(3) or '', (m.group(4) or '')[1:]
    if authority.count('@') != 1:
        reject('authority')
    userinfo, hostport = authority.split('@')
    if ':' in userinfo or '%' in userinfo:
        reject('userinfo')
    user = userinfo
    if not re.fullmatch(r'[A-Za-z0-9._-]{1,63}', user):
        reject('user')
    hm = re.fullmatch(r'([A-Za-z0-9.-]*)(?::([0-9]{1,5}))?', hostport)
    if not hm:
        reject('hostport')
    host, port = hm.group(1), int(hm.group(2) or 5432)
    if not 1 <= port <= 65535:
        reject('port')
    if '%' in path or not re.fullmatch(r'/[A-Za-z0-9_-]{1,63}', path):
        reject('dbname')
    db = path[1:]

    params = {}
    if query:
        for item in query.split('&'):
            key, sep, value = item.partition('=')
            if not sep or not key or not value or '=' in value:
                reject('param-shape')
            if '%' in key or '%' in value:
                reject('param-encoding')
            if key not in ('sslmode', 'host'):          # exact, case-sensitive allowlist
                reject('param-name')
            if key in params:
                reject('param-duplicate')
            params[key] = value

    if 'host' in params:                                   # isolated rehearsal over a Unix socket
        sock = params['host']
        if host not in ('', 'localhost'):
            reject('isolated-authority')
        if not re.fullmatch(r'/[A-Za-z0-9._/-]{1,200}', sock) or '..' in sock.split('/'):
            reject('socket-path')
        st = os.stat(sock) if os.path.isdir(sock) else None
        if st is None or st.st_uid != os.getuid() or st.st_mode & 0o022:
            reject('socket-dir')
        if params.get('sslmode', 'disable') != 'disable':
            reject('isolated-ssl')
        if port < 1024:
            reject('port')
        return ('isolated', sock, port, user, db, 'disable', user)     # a socket has no pooler: login user == role

    if not host or not re.fullmatch(r'[a-z0-9-]+(\.[a-z0-9-]+)+', host) or re.fullmatch(r'[0-9.]+', host):
        reject('host')
    if not (host.endswith('.pooler.supabase.com') or re.fullmatch(r'db\.[a-z0-9]{20}\.supabase\.co', host)):
        reject('host-not-supabase')
    if port != 5432:
        reject('port')                                     # transaction pooler / other ports are not used
    if db != 'postgres':
        reject('identity')
    if host.endswith('.pooler.supabase.com'):              # Supavisor: tenant-qualified login, backend role postgres
        if not re.fullmatch(r'postgres\.[a-z0-9]{20}', user):
            reject('pooler-user')
    elif user != 'postgres':                               # direct connection: plain postgres
        reject('direct-user')
    ssl = params.get('sslmode')
    if ssl not in ALLOWED_SSL_PROD:
        reject('tls')
    return ('production', host, port, user, db, ssl, 'postgres')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        reject('usage')
    print('|'.join(str(x) for x in parse(sys.argv[1])))
