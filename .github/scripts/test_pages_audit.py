# The deployment comparison of pages-audit.py, with the network replaced: it must fail when the host serves something else.
import contextlib
import email.message
import importlib.util
import io
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('pages_audit', Path(__file__).with_name('pages-audit.py'))
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)

URL = 'https://site.example/'
INDEX = b'<!doctype html><title>app</title>'
RULES = {'Strict-Transport-Security': 'max-age=31536000', 'X-Content-Type-Options': 'nosniff'}


class Deployment(unittest.TestCase):
    def run_audit(self, headers_file=True, fault=None):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'index.html').write_bytes(INDEX)
            (root / 'app.js').write_bytes(b'1')
            if headers_file:
                (root / '_headers').write_text('/*\n' + ''.join(f'  {name}: {value}\n' for name, value in RULES.items()))
            requested = []

            def serve(uri, timeout):
                name = uri.removeprefix(URL) if uri.startswith(URL) else ''
                requested.append(name)
                deep = name == 'overview'
                body = INDEX if deep or not name else (root / name).read_bytes()
                if fault == 'deep-body' and deep:
                    body = b'another page'
                message = email.message.Message()
                message['Content-Type'] = ('application/octet-stream' if fault == 'deep-mime' and deep
                                           else 'text/javascript' if name.endswith('.js') else 'text/html')
                for header, value in RULES.items():
                    if not (header == 'X-Content-Type-Options' and (fault == 'asset-header' and name == 'app.js' or fault == 'deep-header' and deep)):
                        message[header] = value
                response = io.BytesIO(body)
                response.headers = message
                response.url = URL if uri.startswith('http:') else uri
                return response

            original, audit.urlopen = audit.urlopen, serve
            try:
                with contextlib.redirect_stdout(io.StringIO()):
                    findings = audit.audit_deployment(root, audit.build_files(root), URL)
            finally:
                audit.urlopen = original
            return findings, requested

    def test_a_faithful_deployment_passes_and_the_headers_file_is_not_requested(self):
        findings, requested = self.run_audit()
        self.assertEqual(findings, 0)
        self.assertNotIn('_headers', requested)
        self.assertIn('overview', requested)

    def test_each_wrong_answer_is_a_finding(self):
        for fault in ('asset-header', 'deep-header', 'deep-body', 'deep-mime'):
            with self.subTest(fault):
                self.assertGreater(self.run_audit(fault=fault)[0], 0)

    def test_a_build_without_a_headers_file_is_compared_as_before(self):
        # The GitHub Pages build: files are compared, and no deep link is asked for.
        findings, requested = self.run_audit(headers_file=False)
        self.assertEqual(findings, 0)
        self.assertNotIn('overview', requested)


if __name__ == '__main__':
    unittest.main()
