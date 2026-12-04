#!/usr/bin/env python3
"""Synthetic local files only; no credentials, database or provider requests."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('evidence', HERE / 'verify-backup-evidence.py')
evidence = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evidence)


class BackupEvidence(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix='backup-evidence-'))
        self.addCleanup(shutil.rmtree, self.root)
        for name in evidence.REQUIRED:
            self.write(name, b'{}' if name.endswith('.json') else b'synthetic fixture\n')
        self.write('capture-status.json', json.dumps({'status': 'CAPTURED_NOT_RESTORE_VERIFIED', 'roleCatalogStable': True}).encode())
        receipt = {key: 'PASS' for key in evidence.COMPARISONS}
        receipt.update(fullRestore='FAIL', scopedRestore='PASS_EXCLUDING_VAULT', schemaTextComparison='PASS_EXCLUDING_VAULT')
        self.write('restore.json', json.dumps(receipt).encode())
        self.manifest()

    def write(self, name, data):
        path = self.root / name
        path.write_bytes(data)
        path.chmod(0o600)

    def manifest(self, exclude=()):
        lines = [hashlib.sha256((self.root / name).read_bytes()).hexdigest() + '  ' + name for name in sorted(evidence.REQUIRED - set(exclude))]
        self.write('SHA256SUMS', ('\n'.join(lines) + '\n').encode())

    def run_cli(self, *args):
        return subprocess.run([sys.executable, '-I', str(HERE / 'verify-backup-evidence.py'), str(self.root), *args], capture_output=True, text=True, timeout=10)

    def test_intact_backup_never_promotes_vault_failure_or_live_database(self):
        result = evidence.verify(self.root, 'restore.json')
        self.assertEqual(result['integrity']['status'], 'PASS')
        self.assertEqual(result['restoreEvidence'], {'status': 'UNVERIFIED', 'fullPlatform': 'FAIL_REPORTED',
                         'vaultExcluded': 'PASS_REPORTED', 'receiptBoundToDump': False})
        for name in ['liveDatabase', 'oauthJwtRecovery', 'externalDumpChecksum']:
            self.assertEqual(result[name], 'UNVERIFIED')
        self.assertEqual(result['productionApproval'], 'NOT_GRANTED')

    def test_cli_without_restore_receipt_is_not_restore_verification(self):
        result = self.run_cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)['restoreEvidence']['status'], 'UNVERIFIED')

    def test_independent_dump_digest_can_be_checked(self):
        digest = hashlib.sha256((self.root / 'database.dump').read_bytes()).hexdigest()
        self.assertEqual(evidence.verify(self.root, expected_dump_sha256=digest)['externalDumpChecksum'], 'MATCH')
        with self.assertRaises(evidence.EvidenceError):
            evidence.verify(self.root, expected_dump_sha256='0' * 64)

    def test_corrupt_or_missing_files_fail(self):
        self.write('database.dump', b'changed')
        self.assertEqual(self.run_cli().returncode, 1)
        (self.root / 'database.dump').unlink()
        self.assertEqual(self.run_cli().returncode, 1)

    def test_empty_and_incomplete_manifest_cannot_succeed(self):
        for exclude in [evidence.REQUIRED, {'database.dump'}, {'roles.sql'}, {'source-inventory.json'}]:
            with self.subTest(exclude=exclude):
                self.manifest(exclude)
                self.assertEqual(self.run_cli().returncode, 1)

    def test_unsafe_paths_and_duplicate_entries_fail_without_leaking_input(self):
        original = (self.root / 'SHA256SUMS').read_bytes()
        for name in ['../private-token', '/private-token', 'sub/private-token', 'database.dump']:
            self.write('SHA256SUMS', original + ('0' * 64 + '  ' + name + '\n').encode())
            result = self.run_cli()
            self.assertEqual(result.returncode, 1)
            self.assertNotIn('private-token', result.stdout + result.stderr)

    def test_world_readable_backup_or_artifact_fails(self):
        self.root.chmod(0o755)
        self.assertEqual(self.run_cli().returncode, 1)
        self.root.chmod(0o700)
        (self.root / 'roles.sql').chmod(0o644)
        self.assertEqual(self.run_cli().returncode, 1)

    def test_symlink_and_fifo_are_not_read(self):
        target = self.root / 'database.dump'
        target.unlink()
        target.symlink_to(self.root / 'roles.sql')
        self.assertEqual(self.run_cli().returncode, 1)
        target.unlink()
        os.mkfifo(target, 0o600)
        self.assertEqual(self.run_cli().returncode, 1)

    def test_restore_receipt_cannot_escape_or_follow_symlink(self):
        (self.root / 'linked').symlink_to(self.root, target_is_directory=True)
        for relative in ['../restore.json', '/restore.json', 'linked/restore.json']:
            self.assertEqual(self.run_cli('--restore-status', relative).returncode, 1)

    def test_role_drift_and_incomplete_capture_fail_even_with_updated_hashes(self):
        self.write('roles-after.json', b'{"changed": true}')
        self.manifest()
        self.assertEqual(self.run_cli().returncode, 1)
        self.write('roles-after.json', b'{}')
        self.manifest()
        self.write('capture-status.json', b'{"status":"INCOMPLETE"}')
        self.assertEqual(self.run_cli().returncode, 1)

    def test_missing_comparison_does_not_promote_scoped_restore(self):
        self.write('restore.json', b'{"fullRestore":"FAIL","scopedRestore":"PASS_EXCLUDING_VAULT"}')
        result = evidence.verify(self.root, 'restore.json')
        self.assertEqual(result['restoreEvidence']['vaultExcluded'], 'UNVERIFIED')
        self.assertEqual(result['restoreEvidence']['fullPlatform'], 'FAIL_REPORTED')

    def test_private_json_is_not_printed_on_success_or_error(self):
        self.write('restore.json', b'{"private":"do-not-print-this"}')
        result = self.run_cli('--restore-status', 'restore.json')
        self.assertEqual(result.returncode, 0)
        self.assertNotIn('do-not-print-this', result.stdout + result.stderr)
        self.write('restore.json', b'{"private":"do-not-print-this"')
        result = self.run_cli('--restore-status', 'restore.json')
        self.assertEqual(result.returncode, 1)
        self.assertNotIn('do-not-print-this', result.stdout + result.stderr)

    def test_receipt_binding_and_full_pass_path(self):
        receipt = json.loads((self.root / 'restore.json').read_text())
        receipt['dumpSha256'] = hashlib.sha256((self.root / 'database.dump').read_bytes()).hexdigest()
        self.write('restore.json', json.dumps(receipt).encode())
        result = evidence.verify(self.root, 'restore.json')['restoreEvidence']
        self.assertTrue(result['receiptBoundToDump'])
        self.assertEqual(result['status'], 'PARTIAL')
        self.assertEqual(result['fullPlatform'], 'FAIL_REPORTED')
        receipt['fullRestore'] = 'PASS'
        self.write('restore.json', json.dumps(receipt).encode())
        self.assertEqual(evidence.verify(self.root, 'restore.json')['restoreEvidence']['fullPlatform'], 'PASS_REPORTED')
        receipt.pop('dumpSha256')
        self.write('restore.json', json.dumps(receipt).encode())
        result = evidence.verify(self.root, 'restore.json')['restoreEvidence']
        self.assertFalse(result['receiptBoundToDump'])
        self.assertEqual(result['fullPlatform'], 'UNVERIFIED')
        self.assertEqual(result['status'], 'UNVERIFIED')

    def test_receipt_for_another_dump_is_rejected(self):
        self.write('restore.json', json.dumps({'dumpSha256': '0' * 64, 'fullRestore': 'PASS'}).encode())
        with self.assertRaisesRegex(evidence.EvidenceError, '^restore-receipt-dump-mismatch$'):
            evidence.verify(self.root, 'restore.json')

    def test_deep_json_keeps_constant_error_output(self):
        self.write('restore.json', b'{"private":' + b'[' * 100_000 + b'0' + b']' * 100_000 + b'}')
        result = self.run_cli('--restore-status', 'restore.json')
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stderr, '')
        self.assertEqual(json.loads(result.stdout)['reason'], 'backup-evidence-check-failed')

    def test_empty_artifact_and_missing_capture_have_precise_failures(self):
        self.write('database.dump', b'')
        self.manifest()
        with self.assertRaisesRegex(evidence.EvidenceError, '^empty-required-artifact$'):
            evidence.verify(self.root)
        self.write('database.dump', b'fixture')
        self.manifest()
        (self.root / 'capture-status.json').unlink()
        with self.assertRaises(FileNotFoundError):
            evidence.verify(self.root)

    def test_symlinked_manifest_and_oversized_receipt_fail_closed(self):
        manifest = self.root / 'SHA256SUMS'
        contents = manifest.read_bytes()
        manifest.unlink()
        manifest.symlink_to(self.root / 'roles.sql')
        self.assertEqual(self.run_cli().returncode, 1)
        manifest.unlink()
        self.write('SHA256SUMS', contents)
        self.write('restore.json', b' ' * (2 * 1024 * 1024 + 1))
        with self.assertRaisesRegex(evidence.EvidenceError, '^evidence-too-large$'):
            evidence.verify(self.root, 'restore.json')


if __name__ == '__main__':
    unittest.main()
