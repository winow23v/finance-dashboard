"""Shared resource/billing helpers. No provisioning state or request builder imports."""
import hashlib
import json
import math
import os
import tempfile
import time
from pathlib import Path

READ_METHODS = frozenset({
    'list_region_subscriptions', 'list_compartments', 'list_availability_domains',
    'list_instances', 'get_instance', 'get_image', 'list_boot_volumes', 'list_volumes',
    'list_boot_volume_attachments', 'list_volume_attachments', 'list_vnic_attachments',
    'get_vnic', 'list_boot_volume_backups', 'list_volume_backups',
    'request_summarized_usages', 'list_budgets', 'list_alert_rules',
})

def read_json(path):
    return json.loads(Path(path).read_text())

def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def atomic_json(path, data, mode=0o600):
    path = Path(path)
    payload = json.dumps(data, ensure_ascii=False, allow_nan=False, indent=2).encode()+b'\n'
    fd, temporary = tempfile.mkstemp(prefix='.'+path.name, dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as output:
            os.fchmod(output.fileno(), mode)
            output.write(payload); output.flush(); os.fsync(output.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_DIRECTORY | os.O_RDONLY)
        try: os.fsync(directory)
        finally: os.close(directory)
    finally:
        Path(temporary).unlink(missing_ok=True)

def finite(value):
    return type(value) in (int, float) and math.isfinite(value)

class Reader:
    """Extracted bounded, no-retry OCI reader with a fixed read-operation allowlist."""
    def __init__(self, config, *, sdk=None):
        if sdk is None:
            import oci as sdk
        self.sdk, self.config = sdk, config
        self.errors, self.operations = {}, []
        self.started = time.monotonic()

    def client(self, kind, region=None):
        config = dict(self.config)
        if region: config['region'] = region
        return kind(config, timeout=(3, 8), retry_strategy=self.sdk.retry.NoneRetryStrategy())

    def call(self, label, method, **kwargs):
        name = method.__name__
        if name not in READ_METHODS:
            raise RuntimeError('OCI_OPERATION_NOT_READ_ONLY: '+name)
        if len(self.operations)>=256 or time.monotonic()-self.started>400:
            self.errors[label] = {'type': 'ObservationBudgetExceeded'}
            return None
        self.operations.append(name)
        try:
            return method(retry_strategy=self.sdk.retry.NoneRetryStrategy(), **kwargs)
        except Exception as error:
            self.errors[label] = {'type': type(error).__name__, 'http_status': getattr(error, 'status', None)}
            return None

    def fetch(self, label, method, **kwargs):
        rows, page = [], None
        for _ in range(32):
            response = self.call(label, method, **dict(kwargs, **({'page':page} if page else {})))
            if response is None: return None
            rows.extend(getattr(response.data, 'items', response.data))
            page = response.headers.get('opc-next-page')
            if len(rows)>20000: break
            if not page: return rows
        self.errors[label] = {'type': 'PaginationIncomplete'}
        return None
