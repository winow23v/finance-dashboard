#!/usr/bin/env bash
# Guarded write-gate control. Usage: gate-ctl.sh <status|close|open-before-phase18|open-after-phase18> [--apply --confirm-target '<TARGET>']
# status is read-only. The other actions change ACLs only with --apply and the exact TARGET (same guards as every cutover script).
# Exit: 0 ok | 1 failure | 2 guard abort
set -uo pipefail
SD=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd); . "$SD/lib-guard.sh"
action=${1:-}; shift || true
case $action in status|close|open-before-phase18|open-after-phase18) ;; *) echo "ABORT: action must be status|close|open-before-phase18|open-after-phase18"; exit 2 ;; esac
parse_args "$@"; fin_guard; fin_confirm; fin_connect_check
if [ "$action" = status ]; then Q -f "$SD/gate-status.sql"; exit $?; fi
case $action in open-*) [ "$APPLY" != 1 ] || target_lock; require_resolved ;; esac   # never reopen writes while a migration end is unproven
[ "$APPLY" = 1 ] || { echo "Dry run only: would apply $action (add --apply --confirm-target)"; exit 0; }
case $action in close) f=gate-close.sql ;; open-before-phase18) f=gate-open-before-phase18.sql ;; open-after-phase18) f=gate-open-after-phase18.sql ;; esac
Q -f "$SD/$f" || { echo "STOP: $action failed; nothing changed (single transaction)"; exit 1; }
Q -f "$SD/gate-status.sql"
