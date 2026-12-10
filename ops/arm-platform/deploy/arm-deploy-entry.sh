#!/bin/bash
# Forced command for the `armdeploy` SSH key: `deploy <app> <image@sha256:..>` | `rollback <app>` | `status <app>`. Nothing else is executable.
set -euo pipefail
read -r action app image extra <<<"${SSH_ORIGINAL_COMMAND:-}"
[ -z "${extra:-}" ] || { echo "too many arguments" >&2; exit 2; }
case ${action:-} in
  deploy)   [ -n "${image:-}" ] || { echo "image required" >&2; exit 2; };;
  rollback|status) [ -z "${image:-}" ] || { echo "no image argument" >&2; exit 2; };;
  *) echo "allowed: deploy|rollback|status" >&2; exit 2;;
esac
exec sudo -n /usr/local/sbin/arm-deploy "$action" "${app:-}" ${image:+"$image"}
