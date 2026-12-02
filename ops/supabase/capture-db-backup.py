#!/usr/bin/env python3
"""Execute existing B/C/D backup steps using a one-use local libpq session."""
import hashlib
import json
import os
from pathlib import Path
import re
import select
import socket
import stat
import struct
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

HERE = Path(__file__).resolve().parent
# Pinned, repository-relative inputs. Verified before any credential handoff so a
# missing or altered file stops the run without consuming the one-use session.
REQUIRED_INPUTS = {
    'backup-data-manifest.sql': '100437ca6ac8df3f3e96d39cc83acbc38c62326fbbc99ddb0fef20a54faefade',
    'backup-inventory.sql': '5eebcd60d6649b2ed56ff805a21819c59f4e1264251f8a95aa6754d89c232da3',
}


def preflight_inputs(base=HERE):
    """Return (reason, file name) for the first bad input, or None. Never reads settings."""
    for name, expected in REQUIRED_INPUTS.items():
        path = base / name
        if not path.is_file():
            return ('missing', name)
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            return ('checksum-mismatch', name)
    return None
ROLE_SQL = """select jsonb_build_object(
 'roles',(select jsonb_agg(jsonb_build_object('name',rolname,'super',rolsuper,
 'inherit',rolinherit,'createRole',rolcreaterole,'createDb',rolcreatedb,
 'login',rolcanlogin,'replication',rolreplication,'connections',rolconnlimit,
 'validUntil',rolvaliduntil,'bypassRls',rolbypassrls,'config',rolconfig) order by rolname)
 from pg_roles where rolname !~ '^pg_'),
 'members',(select coalesce(jsonb_agg(jsonb_build_object('role',r.rolname,'member',m.rolname,
 'grantor',g.rolname,'admin',a.admin_option,'inherit',a.inherit_option,'set',a.set_option)
 order by r.rolname,m.rolname,g.rolname),'[]'::jsonb) from pg_auth_members a
 join pg_roles r on r.oid=a.roleid join pg_roles m on m.oid=a.member
 join pg_roles g on g.oid=a.grantor));"""
META_SQL = """select jsonb_build_object('version',current_setting('server_version'),
 'versionNum',current_setting('server_version_num')::int,
 'readOnly',current_setting('transaction_read_only'),
 'owner',pg_get_userbyid(datdba),'encoding',pg_encoding_to_char(encoding),
 'collate',datcollate,'ctype',datctype,'databaseAcl',datacl)
 from pg_database where datname=current_database();"""
EXT_SQL = """select coalesce(jsonb_agg(jsonb_build_object('name',e.extname,'version',e.extversion,
 'schema',n.nspname,'owner',pg_get_userbyid(e.extowner)) order by e.extname),'[]'::jsonb)
 from pg_extension e join pg_namespace n on n.oid=e.extnamespace;"""


def load_validator():
    spec = __import__('importlib.util', fromlist=['spec_from_file_location'])
    module_spec = spec.spec_from_file_location('db_handoff', HERE / 'share-db-session.py')
    module = spec.module_from_spec(module_spec)
    module_spec.loader.exec_module(module)
    return module


def receive_session(endpoint):
    endpoint = Path(endpoint).resolve()
    root = Path.home() / 'finance-db-backups'
    if endpoint.parent.parent != root or not endpoint.parent.name.startswith('.db-session-'):
        raise RuntimeError('Invalid local session path')
    for path, mode in [(endpoint.parent, 0o700), (endpoint, 0o600)]:
        if path.stat().st_uid != os.getuid() or stat.S_IMODE(path.stat().st_mode) != mode:
            raise RuntimeError('Invalid local session permissions')
    if not stat.S_ISSOCK(endpoint.stat().st_mode):
        raise RuntimeError('Local session is not a socket')
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(10)
        client.connect(str(endpoint))
        _, uid, _ = struct.unpack('3i', client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        if uid != os.getuid():
            raise RuntimeError('Local session owner mismatch')
        def read_exact(count):
            value = b''
            while len(value) < count:
                part = client.recv(count-len(value))
                if not part:
                    raise RuntimeError('Incomplete local session')
                value += part
            return value
        count = struct.unpack('!I', read_exact(4))[0]
        if not 0 < count <= 65536:
            raise RuntimeError('Invalid local session size')
        settings = json.loads(read_exact(count))
    # Same validation as the sender: no service files/host overrides, single host, TLS mandatory for TCP.
    return load_validator().validate_settings(settings)


def main():
    os.umask(0o077)
    problem = preflight_inputs()
    if problem:
        print('PREFLIGHT_FAILED stage=required-inputs reason=%s file=%s' % problem, file=sys.stderr)
        raise SystemExit(2)
    try:
        settings = receive_session(sys.argv[1])
    except RuntimeError as error:
        print('PREFLIGHT_FAILED stage=session-settings reason=%s' % str(error).split(':')[0], file=sys.stderr)
        raise SystemExit(2)
    root = Path.home() / 'finance-db-backups'
    original = {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in root.iterdir() if p.is_file()}
    destination = Path(tempfile.mkdtemp(prefix='phase18-2-', dir=root))
    print('BACKUP_DIRECTORY=' + str(destination), flush=True)
    env = {k:v for k,v in os.environ.items() if not k.startswith('PG')}
    env.update(settings)
    settings.clear()
    if not load_validator().is_socket_host(env['PGHOST']):    # settings were validated above (single host); TCP needs TLS
        env.setdefault('PGSSLMODE','require')
        if env['PGSSLMODE'] not in ('require','verify-ca','verify-full'):
            raise RuntimeError('TLS required')
    env['PGAPPNAME'] = 'finance-phase18-backup'
    env['PGCONNECT_TIMEOUT'] = '15'
    env['PGOPTIONS'] = env.get('PGOPTIONS','') + ' -c default_transaction_read_only=on -c timezone=UTC'
    keeper = None
    keeper_log = None
    state = dict(status='INCOMPLETE',startedAt=datetime.now(timezone.utc).isoformat(),stage='connect')
    statefile = destination / 'capture-status.json'

    def save_state():
        statefile.write_text(json.dumps(state,indent=2)+'\n')

    def run(args, output, logname, input_text=None):
        with (destination / output).open('wb') as stdout, (destination / logname).open('ab') as stderr:
            result = subprocess.run(args,env=env,input=input_text.encode() if input_text else None,
                                    stdout=stdout,stderr=stderr,timeout=600)
        if result.returncode:
            raise RuntimeError('Client command failed: ' + logname)

    def query(sql, output, snapshot=None):
        prefix = 'begin isolation level repeatable read read only;'
        if snapshot:
            prefix += "set transaction snapshot '" + snapshot + "';"
        run(['psql','-X','-qAt','-w','-v','ON_ERROR_STOP=1'],output,'query-private.log',
            prefix+sql+'rollback;')

    try:
        save_state()
        query(META_SQL,'source-metadata.json')
        meta = json.loads((destination / 'source-metadata.json').read_text())
        if meta['readOnly'] != 'on' or meta['versionNum']//10000 != 17:
            raise RuntimeError('Read-only PostgreSQL 17 required for installed restore tools')
        state['serverVersion'] = meta['version']
        print('SERVER_VERSION=' + meta['version'],flush=True)
        for tool in ('pg_dump','pg_dumpall','pg_restore','psql'):
            result = subprocess.run([tool,'--version'],capture_output=True,text=True,check=True)
            if not re.search(r'\b17\.',result.stdout):
                raise RuntimeError('Client major mismatch')
            with (destination / 'client-versions.txt').open('a') as f:
                f.write(result.stdout)
        state['stage'] = 'export-snapshot'
        save_state()
        keeper_log = (destination / 'snapshot-private.log').open('ab')
        keeper = subprocess.Popen(['psql','-X','-qAt','-w','-v','ON_ERROR_STOP=1'],env=env,
                                  stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=keeper_log,text=True)
        keeper.stdin.write("begin isolation level repeatable read read only;set local idle_in_transaction_session_timeout='20min';select pg_export_snapshot();\n")
        keeper.stdin.flush()
        if not select.select([keeper.stdout],[],[],45)[0]:
            raise RuntimeError('Snapshot export timed out')
        snapshot = keeper.stdout.readline().strip()
        if not re.fullmatch(r'[0-9A-Fa-f]+-[0-9A-Fa-f]+-[0-9]+',snapshot):
            raise RuntimeError('Snapshot export failed')
        state['stage'] = 'snapshot-evidence'
        state['snapshotId'] = snapshot
        save_state()
        manifest = destination / 'backup-data-manifest.sql'
        manifest.write_bytes((HERE / 'backup-data-manifest.sql').read_bytes())
        run(['psql','-X','-qAt','-w','-v','ON_ERROR_STOP=1',
             '-c',"begin isolation level repeatable read read only;set transaction snapshot '"+snapshot+"';",
             '-f',str(manifest),'-c','rollback;'], 'source-data.txt','manifest-private.log')
        query(ROLE_SQL,'source-roles.json',snapshot)
        query(EXT_SQL,'source-extensions.json',snapshot)
        (destination / 'inventory.sql').write_bytes((HERE / 'backup-inventory.sql').read_bytes())
        run(['psql','-X','-qAt','-w','-v','ON_ERROR_STOP=1',
             '-c',"begin isolation level repeatable read read only;set transaction snapshot '"+snapshot+"';",
             '-f',str(destination/'inventory.sql'),'-c','rollback;'],
            'source-inventory.json','inventory-private.log')
        state['stage'] = 'database-dump'
        save_state()
        run(['pg_dump','-w','--format=custom','--lock-wait-timeout=5s','--snapshot='+snapshot,
             '--file='+str(destination/'database.dump.partial')], 'dump-stdout.log','dump-private.log')
        state['stage'] = 'roles-dump'
        save_state()
        run(['pg_dumpall','-w','--roles-only','--no-role-passwords',
             '--file='+str(destination/'roles.sql.partial')], 'roles-stdout.log','roles-private.log')
        query(ROLE_SQL,'roles-after.json')
        if json.loads((destination/'source-roles.json').read_text()) != json.loads((destination/'roles-after.json').read_text()):
            raise RuntimeError('Roles or memberships changed during capture')
        state['stage'] = 'archive-validation'
        save_state()
        run(['pg_restore','--list',str(destination/'database.dump.partial')], 'archive.contents','archive-private.log')
        run(['pg_restore','--schema-only','--file='+str(destination/'schema-source.sql'),
             str(destination/'database.dump.partial')], 'schema-stdout.log','schema-private.log')
        for name in ('database.dump.partial','roles.sql.partial','source-data.txt','source-inventory.json'):
            if (destination/name).stat().st_size == 0:
                raise RuntimeError('Required capture artifact empty')
        keeper.stdin.write('rollback;\n\\q\n')
        keeper.stdin.flush()
        keeper.wait(timeout=15)
        keeper = None
        keeper_log.close()
        keeper_log = None
        for name in ('dump-private.log','roles-private.log','manifest-private.log','inventory-private.log','query-private.log'):
            if (destination/name).stat().st_size:
                raise RuntimeError('Capture diagnostics require review: '+name)
        for p in root.iterdir():
            if p.name in original and hashlib.sha256(p.read_bytes()).hexdigest() != original[p.name]:
                raise RuntimeError('An existing backup file changed')
        (destination/'database.dump.partial').rename(destination/'database.dump')
        (destination/'roles.sql.partial').rename(destination/'roles.sql')
        hashes=[]
        for p in sorted(destination.iterdir()):
            if p.is_file():
                p.chmod(0o600)
                if p != statefile:
                    hashes.append(hashlib.sha256(p.read_bytes()).hexdigest()+'  '+p.name)
        (destination/'SHA256SUMS').write_text('\n'.join(hashes)+'\n')
        with (destination/'checksum-verify.log').open('w') as log:
            subprocess.run(['sha256sum','-c','SHA256SUMS'],cwd=destination,stdout=log,stderr=log,check=True)
        state.update(status='CAPTURED_NOT_RESTORE_VERIFIED',stage='capture-complete',
                     completedAt=datetime.now(timezone.utc).isoformat(),
                     originalBackupFilesUnchanged=True,roleCatalogStable=True)
        save_state()
        print('CAPTURE_STATUS=CAPTURED_NOT_RESTORE_VERIFIED',flush=True)
        for name in ('database.dump','roles.sql'):
            p=destination/name
            print(name,'bytes='+str(p.stat().st_size),'sha256='+hashlib.sha256(p.read_bytes()).hexdigest(),flush=True)
        return 0
    except Exception as error:
        state.update(status='INCOMPLETE',errorType=type(error).__name__)
        save_state()
        print('CAPTURE_STATUS=INCOMPLETE; stage='+state['stage']+'; inspect private diagnostics without sharing connection values.',flush=True)
        return 1
    finally:
        if keeper is not None:
            try:
                keeper.stdin.write('rollback;\n\\q\n')
                keeper.stdin.flush()
                keeper.wait(timeout=10)
            except Exception:
                keeper.terminate()
                keeper.wait(timeout=5)
        if keeper_log is not None:
            keeper_log.close()
        env.clear()


if __name__ == '__main__':
    raise SystemExit(main())
