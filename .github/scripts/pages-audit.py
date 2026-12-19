"""Audit Pages artifacts without logging matched values or remote response bodies."""
import argparse
import base64
import json
import os
import re
import subprocess
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen


# The host's bot filter refuses the default Python-urllib signature with 403, so the audit names itself.
USER_AGENT = 'FinanceDashboard-PagesAudit/1.0'


SECRET_PATTERNS = {
    'Supabase secret key': rb'sb_secret_[A-Za-z0-9_-]{20,}',
    'OpenAI/Anthropic key': rb'sk-(?:proj-|ant-api[0-9]+-)?[A-Za-z0-9_-]{24,}',
    'GitHub token': rb'(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})',
    'AWS access key ID': rb'\b(?:AKIA|ASIA)[A-Z0-9]{16}\b',
    'Stripe restricted/secret key': rb'\b[rs]k_live_[A-Za-z0-9]{16,}\b',
    'Slack token': rb'\bxox[baprs]-[A-Za-z0-9-]{16,}\b',
    'Private key': rb'-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----',
}
JWT = re.compile(rb'\beyJ[A-Za-z0-9_-]+\.(eyJ[A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+\b')
BUILD_PATTERNS = {
    'Source map reference': rb'(?m)(?://[#@]|/\*[#@])\s*sourceMappingURL\s*=',
    # Supabase Auth bundles a template-literal localhost:9999 SDK fallback.
    'Development network endpoint': rb'https?://(?!localhost:9999`)(?:localhost|127\.0\.0\.1|0\.0\.0\.0|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(?:[/:]|["\x27])',
    'Internal filesystem path': rb'(?:/home/[\w.-]+/projects/|/opt/finance-us-market/|/var/lib/finance-us-market/)',
    'Test email address': rb'[\w.+-]+@(?:example\.(?:com|net|org)|example\.test)\b',
    'Work note': r'(?im)(?:<!--|/\*|^\s*//)\s*(?:TODO\b|FIXME\b|HACK\b|작업 메모)',
}


class Policies(HTMLParser):
    def __init__(self, body):
        super().__init__()
        self.csp = self.referrer = None
        self.asset_seen = False
        self.feed(body.decode('utf-8'))

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in ('script', 'link', 'style'):
            self.asset_seen = True
        if tag != 'meta':
            return
        if not self.asset_seen and attrs.get('http-equiv', '').lower() == 'content-security-policy':
            self.csp = attrs.get('content')
        if attrs.get('name', '').lower() == 'referrer':
            self.referrer = attrs.get('content')


def inspect(path, body, patterns):
    findings = [(label, match.start()) for label, pattern in patterns.items()
                for match in re.finditer(pattern if isinstance(pattern, bytes) else pattern.encode(), body)]
    for match in JWT.finditer(body):
        payload = match[1]
        try:
            claims = json.loads(base64.urlsafe_b64decode(payload + b'=' * (-len(payload) % 4)))
        except (ValueError, UnicodeError):
            continue
        if isinstance(claims, dict) and claims.get('role') == 'service_role':
            findings.append(('Supabase service_role JWT', match.start()))
    for label in sorted({label for label, _ in findings}):
        offset = next(offset for name, offset in findings if name == label)
        print(f'{path}:{body.count(bytes((10,)), 0, offset) + 1}: {label}')
    return len(findings)


def build_files(root):
    files = [p.relative_to(root) for p in sorted(root.rglob('*')) if p.is_file()]
    if Path('index.html') not in files:
        raise ValueError('Build index.html is missing')
    return files


def audit_build(root, files):
    findings = 0
    for path in files:
        if path.suffix.lower() == '.map' or any(part.startswith('.') for part in path.parts):
            print(f'{path}: unexpected deployable file')
            findings += 1
        body = (root / path).read_bytes()
        findings += inspect(path, body, SECRET_PATTERNS | BUILD_PATTERNS)
    policy = Policies((root / 'index.html').read_bytes())
    if not policy.csp or "'unsafe-eval'" in policy.csp or "object-src 'none'" not in policy.csp:
        print('index.html: missing or invalid CSP before asset tags')
        findings += 1
    if policy.referrer != 'strict-origin-when-cross-origin':
        print('index.html: expected referrer policy is missing')
        findings += 1
    print(f'Build: {len(files)} files, {findings} findings')
    return findings


def security_warning(message):
    """A known, accepted security gap: printed, annotated in Actions and listed in the job summary; never a pass."""
    print(f'SECURITY WARNING: {message}')
    if os.environ.get('GITHUB_ACTIONS') == 'true':
        print(f'::warning title=Pages security header::{message}')
    summary = os.environ.get('GITHUB_STEP_SUMMARY')
    if summary:
        with open(summary, 'a', encoding='utf-8') as handle:
            handle.write(f'- :warning: SECURITY WARNING: {message}\n')


def header_rules(path):
    """The headers of the `/*` rule, the only one this build writes."""
    lines = path.read_text().splitlines()
    return dict(tuple(part.strip() for part in line.split(':', 1)) for line in lines if line.startswith('  ') and ':' in line)


def fetch(url):
    """Every request of the deployment audit; urllib keeps the header when it follows a redirect."""
    return urlopen(Request(url, headers={'User-Agent': USER_AGENT}), timeout=20)


def audit_deep_link(root, url, required):
    """An address with no file of its own must answer the same app, under the same headers."""
    try:
        response = fetch(url + 'overview')
    except HTTPError as error:
        print(f'deep link: returned HTTP {error.code}')
        return 1
    findings = 0
    with response:
        expected = (root / 'index.html').read_bytes()
        if response.url != url + 'overview' or response.read(len(expected) + 1) != expected:
            print('deep link: did not answer the audited index.html')
            findings += 1
        if response.headers.get_content_type() != 'text/html':
            print('deep link: unexpected response MIME type')
            findings += 1
        for name, value in required.items():
            if response.headers.get(name) != value:
                print(f'deep link: {name} response header differs from _headers')
                findings += 1
    return findings


def audit_deployment(root, files, url, hsts_unavailable_hosts=()):
    base = urlsplit(url)
    if base.scheme != 'https' or not base.hostname or not url.endswith('/'):
        raise ValueError('Expected an HTTPS Pages URL ending in /')
    findings = 0
    warnings = 0
    try:
        with fetch('http://' + url.removeprefix('https://')) as response:
            if response.url != url:
                print('index.html: HTTP did not redirect to the expected HTTPS page')
                findings += 1
    except HTTPError as error:
        print(f'index.html: HTTP redirect check returned status {error.code}')
        findings += 1
    expected_mime = {'.html': {'text/html'}, '.css': {'text/css'},
                     '.js': {'text/javascript', 'application/javascript'}}
    # A `_headers` file configures the host (Cloudflare Pages) and is not served itself; the headers it names must be.
    required = header_rules(root / '_headers') if Path('_headers') in files else {}
    for path in files:
        if path == Path('_headers'):
            continue
        uri = url if path == Path('index.html') else url + quote(path.as_posix())
        try:
            response = fetch(uri)
        except HTTPError as error:
            # Pages may serve its fallback page with status 404 even by name: the body is still compared below.
            if not (path == Path('404.html') and error.code == 404):
                print(f'{path}: deployed artifact returned HTTP {error.code}')
                findings += 1
                continue
            response = error
        with response:
            if response.url != uri:
                print(f'{path}: unexpected deployed artifact redirect')
                findings += 1
                continue
            if path == Path('index.html'):
                headers = response.headers
                if re.search(r'\bmax-age\s*=\s*[1-9]\d*', headers.get('Strict-Transport-Security', ''), re.I):
                    print('Strict-Transport-Security response header: present (positive max-age)')
                elif base.hostname in hsts_unavailable_hosts:
                    # GitHub Pages offers no way to set response headers on a custom domain. The gap stays visible:
                    # HSTS is reported as NOT applied, and the HTTP->HTTPS redirect check above still has to pass.
                    security_warning(f'{base.hostname}: HSTS NOT applied (no positive max-age); the host offers no '
                                     'response-header setting. HTTPS relies on the HTTP->HTTPS redirect only.')
                    warnings += 1
                else:
                    print('index.html: missing positive HSTS max-age')
                    findings += 1
                for name in ('Content-Security-Policy', 'Referrer-Policy', 'X-Content-Type-Options', 'X-Frame-Options'):
                    state = 'present' if headers.get(name) else 'absent'
                    print(f'{name} response header: {state}')
                    if state == 'absent' and base.hostname in hsts_unavailable_hosts:
                        security_warning(f'{base.hostname}: {name} response header absent '
                                         '(CSP and referrer policy are set by <meta> in index.html, checked in the build audit)'
                                         if name in ('Content-Security-Policy', 'Referrer-Policy')
                                         else f'{base.hostname}: {name} response header absent')
                        warnings += 1
            for name, value in required.items():
                if response.headers.get(name) != value:
                    print(f'{path}: {name} response header differs from _headers')
                    findings += 1
            mime = response.headers.get_content_type()
            if path.suffix in expected_mime and mime not in expected_mime[path.suffix]:
                print(f'{path}: unexpected response MIME type')
                findings += 1
            expected = (root / path).read_bytes()
            if response.read(len(expected) + 1) != expected:
                print(f'{path}: deployed content differs from the audited build')
                findings += 1
    if required:
        findings += audit_deep_link(root, url, required)
    print(f'Deployment: {len(files)} files compared, {findings} regressions, {warnings} security warnings')
    return findings


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    targets = parser.add_mutually_exclusive_group(required=True)
    targets.add_argument('--dist', type=Path)
    targets.add_argument('--tracked', action='store_true')
    parser.add_argument('--url', help='Compare deployment against --dist')
    parser.add_argument('--hsts-unavailable-host', action='append', default=[], metavar='HOST',
                        help='Exact hostname whose hosting cannot send HSTS: a missing header becomes an explicit '
                             'security warning for this host only (all other checks still apply)')
    args = parser.parse_args()
    if args.url and args.tracked:
        parser.error('--url requires --dist')
    if args.hsts_unavailable_host and not args.url:
        parser.error('--hsts-unavailable-host requires --url')
    try:
        if args.tracked:
            output = subprocess.check_output(['git', 'ls-files', '-z'])
            paths = [Path(item.decode()) for item in output.split(b'\0') if item]
            findings = sum(inspect(path, path.read_bytes(), SECRET_PATTERNS)
                           for path in paths if path.is_file() and not path.is_symlink())
            print(f'Tracked snapshot: {len(paths)} paths, {findings} findings')
        else:
            files = build_files(args.dist)
            findings = audit_build(args.dist, files)
            if args.url and not findings:
                findings += audit_deployment(args.dist, files, args.url, set(args.hsts_unavailable_host))
        return int(bool(findings))
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f'Audit execution error ({type(error).__name__})', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
