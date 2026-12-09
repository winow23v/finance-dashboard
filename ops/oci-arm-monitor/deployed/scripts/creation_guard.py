"""Final OCI-05: production provisioning stays closed until a new reviewed change."""
from pathlib import Path

PRODUCTION_ROOT = Path('/home/rocky/oci-arm-monitor')
FINAL_MARKER = 'creation-disabled.json'


def creation_disabled(root):
    # Policy flags, cloud lifecycle, deleted resources and missing state cannot
    # reopen production. Isolated regression fixtures remain usable offline.
    root = Path(root)
    return root.resolve() == PRODUCTION_ROOT or (root / FINAL_MARKER).exists()


def assert_creation_allowed(root):
    if creation_disabled(root):
        raise RuntimeError('OCI05_FINAL_CREATION_PERMANENTLY_DISABLED_NEW_USER_APPROVAL_REQUIRED')
