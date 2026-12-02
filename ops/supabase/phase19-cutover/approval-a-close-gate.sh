#!/usr/bin/env bash
# Approval A step 2: close the stage/review write gate (service_role EXECUTE on those two RPCs only).
# Usage: approval-a-close-gate.sh --preimage <dir> [--apply --confirm-target '<TARGET>']   Env: FIN_URL
# Exit: 0 ok | 1 close failed (single transaction: nothing changed) | 2 guard abort | 3 CRITICAL gate still open
set -uo pipefail
SD=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd); . "$SD/lib-guard.sh"
parse_args "$@"; fin_guard; fin_confirm
Q() { psql "$FIN_URL" -X -qAt -v ON_ERROR_STOP=1 "$@"; }
[ -n "$PREIMAGE" ] && [ -s "$PREIMAGE/preimage.txt" ] && (cd "$PREIMAGE" && sha256sum -c --quiet preimage.sha256 >/dev/null 2>&1) \
  && grep -Fxq "target=$TARGET" "$PREIMAGE/preimage.txt" || { echo "ABORT: --preimage missing/altered or recorded for a different target"; exit 2; }
[ "$APPLY" = 1 ] || { echo "Dry run only: would run gate-close.sql (revokes service_role EXECUTE on stage/review RPC)"; exit 0; }
Q -f "$SD/gate-close.sql" || { echo "STOP: gate close failed; nothing changed (single transaction)"; exit 1; }
ts=$(Q -c "select clock_timestamp()")
echo "gate_closed_at=$ts"; Q -f "$SD/gate-status.sql" | tee "$PREIMAGE/gate-closed.txt"
open=$(Q -c "select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('finance_stage_fundamentals','finance_review_fundamentals') and has_function_privilege('service_role',oid,'EXECUTE')")
[ "$open" = "0" ] || { echo "CRITICAL: gate still open ($open)"; exit 3; }
echo "--- drain (txns that started before the revoke; must reach 0)"; Q -v revoke_ts="'$ts'" -f "$SD/drain-after-revoke.sql"
echo "Restore on abort: psql \"\$FIN_URL\" -f $SD/gate-open-before-phase18.sql (verified to restore the exact original ACL)"
