#!/usr/bin/env python3
"""Check an existing private backup without connecting to a database.

Exit 0 means checksum/coverage checks passed, NOT that restoration succeeded.
The manifest and optional restore receipt are local evidence, not signatures.
No source data, connection settings, paths or receipt contents are printed.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import PurePosixPath
import re
import stat
import sys

REQUIRED = frozenset({
    'database.dump', 'roles.sql', 'archive.contents', 'schema-source.sql',
    'source-data.txt', 'source-inventory.json', 'source-roles.json',
    'roles-after.json', 'source-extensions.json', 'source-metadata.json',
    'client-versions.txt', 'inventory.sql', 'backup-data-manifest.sql',
})
COMPARISONS = (
    'dataFingerprintComparison', 'financeInventoryComparison',
    'rolesAndMembershipsComparison', 'supportedExtensionsComparison',
    'databaseAclComparison',
)


class EvidenceError(Exception):
    """Only constant, non-sensitive error codes may cross the CLI boundary."""


def check_private(info, directory=False):
    kind = stat.S_ISDIR if directory else stat.S_ISREG
    if not kind(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise EvidenceError('unsafe-file-or-permissions')


class Backup:
    def __init__(self, path):
        self.fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            check_private(os.fstat(self.fd), directory=True)
        except Exception:
            self.close()
            raise

    def close(self):
        os.close(self.fd)

    def read(self, relative, limit=None):
        parts = PurePosixPath(relative).parts
        if not parts or relative.startswith('/') or any(p in ('.', '..') for p in parts):
            raise EvidenceError('unsafe-relative-path')
        parent = os.dup(self.fd)
        try:
            for part in parts[:-1]:
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
                os.close(parent)
                parent = child
                check_private(os.fstat(parent), directory=True)
            fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
            with os.fdopen(fd, 'rb') as stream:
                before = os.fstat(stream.fileno())
                check_private(before)
                digest, chunks, size = hashlib.sha256(), [], 0
                while chunk := stream.read(1024 * 1024):
                    size += len(chunk)
                    if limit is not None and size > limit:
                        raise EvidenceError('evidence-too-large')
                    digest.update(chunk)
                    if limit is not None:
                        chunks.append(chunk)
                after = os.fstat(stream.fileno())
                if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns):
                    raise EvidenceError('file-changed-during-read')
                return digest.hexdigest(), size, b''.join(chunks)
        finally:
            os.close(parent)

    def json(self, relative, expected_digest=None):
        digest, _, contents = self.read(relative, limit=2 * 1024 * 1024)
        if expected_digest is not None and digest != expected_digest:
            raise EvidenceError('evidence-changed-after-checksum')
        value = json.loads(contents)
        if not isinstance(value, (dict, list)):
            raise EvidenceError('invalid-json-evidence')
        return value


def verify(path, restore_status=None, expected_dump_sha256=None):
    backup = Backup(path)
    try:
        manifest = backup.read('SHA256SUMS', limit=1024 * 1024)[2].decode('utf-8')
        entries = {}
        for line in manifest.splitlines():
            match = re.fullmatch(r'([0-9a-fA-F]{64}) [ *]([A-Za-z0-9][A-Za-z0-9_.-]{0,127})', line)
            if not match or match[2] in entries or match[2] in ('SHA256SUMS', 'capture-status.json'):
                raise EvidenceError('invalid-or-duplicate-checksum-entry')
            entries[match[2]] = match[1].lower()
        if not REQUIRED.issubset(entries) or len(entries) > 1024:
            raise EvidenceError('incomplete-artifact-coverage')
        for name, expected in entries.items():
            actual, size, _ = backup.read(name)
            if actual != expected:
                raise EvidenceError('checksum-mismatch')
            if name in REQUIRED and not size:
                raise EvidenceError('empty-required-artifact')
        if expected_dump_sha256 is not None and entries['database.dump'] != expected_dump_sha256.lower():
            raise EvidenceError('trusted-dump-checksum-mismatch')
        if backup.json('source-roles.json', entries['source-roles.json']) != backup.json('roles-after.json', entries['roles-after.json']):
            raise EvidenceError('role-catalog-changed')
        capture = backup.json('capture-status.json')
        if not isinstance(capture, dict) or capture.get('status') != 'CAPTURED_NOT_RESTORE_VERIFIED' or capture.get('roleCatalogStable') is not True:
            raise EvidenceError('capture-not-complete')
        restore = {'status': 'UNVERIFIED', 'fullPlatform': 'UNVERIFIED', 'vaultExcluded': 'UNVERIFIED',
                   'receiptBoundToDump': False}
        if restore_status is not None:
            receipt = backup.json(restore_status)
            if not isinstance(receipt, dict):
                raise EvidenceError('invalid-restore-receipt')
            claimed_dump = receipt.get('dumpSha256')
            if claimed_dump is not None:
                if (not isinstance(claimed_dump, str) or not re.fullmatch('[0-9a-fA-F]{64}', claimed_dump)
                        or claimed_dump.lower() != entries['database.dump']):
                    raise EvidenceError('restore-receipt-dump-mismatch')
                restore['receiptBoundToDump'] = True
            # A receipt is a historical assertion. Neither its presence nor
            # checksums of the dump perform or authenticate a restoration.
            restore['fullPlatform'] = 'FAIL_REPORTED' if receipt.get('fullRestore') == 'FAIL' else 'UNVERIFIED'
            if (receipt.get('scopedRestore') == 'PASS_EXCLUDING_VAULT'
                    and receipt.get('schemaTextComparison') == 'PASS_EXCLUDING_VAULT'
                    and all(receipt.get(k) == 'PASS' for k in COMPARISONS)):
                restore['vaultExcluded'] = 'PASS_REPORTED'
                if restore['receiptBoundToDump']:
                    restore['status'] = 'PARTIAL'
            if receipt.get('fullRestore') == 'PASS' and restore['receiptBoundToDump']:
                restore['fullPlatform'] = 'PASS_REPORTED'
        return {
            'checkedAt': datetime.now(timezone.utc).isoformat(),
            'mode': 'offline-read-only',
            'integrity': {'status': 'PASS', 'filesChecked': len(entries), 'requiredArtifactsCovered': True},
            'externalDumpChecksum': 'MATCH' if expected_dump_sha256 else 'UNVERIFIED',
            'capture': 'CAPTURED_NOT_RESTORE_VERIFIED',
            'restoreEvidence': restore,
            'liveDatabase': 'UNVERIFIED',
            'oauthJwtRecovery': 'UNVERIFIED',
            'productionApproval': 'NOT_GRANTED',
        }
    finally:
        backup.close()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('backup_directory')
    parser.add_argument('--restore-status', help='Relative receipt path beneath the private backup directory')
    parser.add_argument('--expected-dump-sha256', type=lambda s: s.lower() if re.fullmatch('[0-9a-fA-F]{64}', s) else parser.error('Expected a SHA256 digest'))
    args = parser.parse_args(argv)
    try:
        result = verify(args.backup_directory, args.restore_status, args.expected_dump_sha256)
    except (OSError, ValueError, RecursionError, EvidenceError):
        # Do not print exception messages: parser/filesystem errors may contain
        # operational paths or attacker-controlled receipt contents.
        print(json.dumps({'integrity': {'status': 'FAIL'}, 'reason': 'backup-evidence-check-failed'}))
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
