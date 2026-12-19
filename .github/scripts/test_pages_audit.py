# The deployment comparison of pages-audit.py, with the network replaced: it must fail when the host serves something else.
import contextlib
import email.message
import importlib.util
import io
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError

spec = importlib.util.spec_from_file_location('pages_audit', Path(__file__).with_name('pages-audit.py'))
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)

URL = 'https://site.example/'
INDEX = b'<!doctype html><title>app</title>'
RULES = {'Strict-Transport-Security': 'max-age=31536000', 'X-Content-Type-Options': 'nosniff'}


class Deployment(unittest.TestCase):
    def run_audit(self, headers_file=True, fault=None, refused=()):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'index.html').write_bytes(INDEX)
            (root / 'app.js').write_bytes(b'1')
            if headers_file:
                (root / '_headers').write_text('/*\n' + ''.join(f'  {name}: {value}\n' for name, value in RULES.items()))
            requested = []

            def serve(request, timeout):
                uri = request.full_url
                name = uri.removeprefix(URL) if uri.startswith(URL) else ''
                requested.append(name)
                # Like the real host: the default Python signature is refused. urllib stores the name as "User-agent".
                if request.get_header('User-agent') != audit.USER_AGENT or uri in refused:
                    raise HTTPError(uri, 403, 'Forbidden', email.message.Message(), None)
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
            output = io.StringIO()
            try:
                with contextlib.redirect_stdout(output):
                    findings = audit.audit_deployment(root, audit.build_files(root), URL)
            finally:
                audit.urlopen = original
            self.output = output.getvalue()
            return findings, requested

    def test_a_faithful_deployment_passes_and_the_headers_file_is_not_requested(self):
        findings, requested = self.run_audit()
        self.assertEqual(findings, 0)
        self.assertNotIn('_headers', requested)
        self.assertIn('overview', requested)

    def test_every_request_names_the_audit_to_a_host_that_refuses_python(self):
        findings, requested = self.run_audit()
        self.assertEqual(findings, 0)
        # The HTTP redirect check (''), index.html (''), every other file and the deep link.
        self.assertEqual(sorted(requested), ['', '', 'app.js', 'overview'])

    def test_a_403_is_still_a_finding_in_every_check(self):
        for uri, line in (('http://site.example/', 'HTTP redirect check returned status 403'),
                          (URL + 'app.js', 'app.js: deployed artifact returned HTTP 403'),
                          (URL + 'overview', 'deep link: returned HTTP 403')):
            with self.subTest(uri):
                self.assertEqual(self.run_audit(refused=(uri,))[0], 1)
                self.assertIn(line, self.output)

    def test_each_wrong_answer_is_a_finding(self):
        for fault in ('asset-header', 'deep-header', 'deep-body', 'deep-mime'):
            with self.subTest(fault):
                self.assertGreater(self.run_audit(fault=fault)[0], 0)

    def test_a_build_without_a_headers_file_is_compared_as_before(self):
        # The GitHub Pages build: files are compared, and no deep link is asked for.
        findings, requested = self.run_audit(headers_file=False)
        self.assertEqual(findings, 0)
        self.assertNotIn('overview', requested)


class Redirect(unittest.TestCase):
    def test_the_user_agent_is_sent_again_after_a_redirect(self):
        seen = []

        class Host(BaseHTTPRequestHandler):
            def do_GET(self):
                seen.append((self.path, self.headers.get('User-Agent')))
                self.send_response(301 if self.path == '/start' else 200)
                if self.path == '/start':
                    self.send_header('Location', '/end')
                self.send_header('Content-Length', '0')
                self.end_headers()

            def log_message(self, *args):
                pass

        with ThreadingHTTPServer(('127.0.0.1', 0), Host) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                with audit.fetch(f'http://127.0.0.1:{server.server_port}/start') as response:
                    self.assertEqual(response.status, 200)
            finally:
                server.shutdown()
        self.assertEqual(seen, [('/start', audit.USER_AGENT), ('/end', audit.USER_AGENT)])


if __name__ == '__main__':
    unittest.main()
