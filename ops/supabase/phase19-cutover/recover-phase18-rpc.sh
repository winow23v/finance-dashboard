#!/usr/bin/env bash
# Explicit recovery: close ONLY finance_store_annual_filing after an interrupted or failed Phase 18 stage.
# Never applies, re-applies or repairs a migration and never touches history.
# Usage: recover-phase18-rpc.sh [--apply --confirm-target '<TARGET>']   (without --apply: read-only status)
# Exit: 0 closed/nothing to do | 1 status shows exposure (no --apply) | 2 guard abort | 3 CRITICAL | 4 drain pending | 5 uncertain
set -uo pipefail
SD=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd); . "$SD/lib-guard.sh"
parse_args "$@"; fin_guard; fin_confirm; fin_connect_check
hist=$(Q -c "select string_agg(version,',' order by version) from supabase_migrations.schema_migrations") || exit 2
case $hist in
  "202611210001,202611210002,202611230001,202611280001") state=NOT_APPLIED ;;
  "202611210001,202611210002,202611230001,202611280001,202611300001") state=PHASE18_APPLIED ;;
  "202611210001,202611210002,202611230001,202611280001,202611300001,202612020001") state=ALL_APPLIED ;;
  *) echo "ABORT: unexpected migration history; investigate manually (no repair)"; exit 2 ;;
esac
exists=$(Q -c "select (to_regprocedure('public.finance_store_annual_filing(jsonb)') is not null)::int") || exit 2
new=$(new_rpc_exec_count) || exit 2; wr=$(write_rpc_exec_count) || exit 2
echo "state=$state new_rpc_exists=$exists new_rpc_api_exec=$new stage_review_api_exec=$wr"
if [ "$state" = NOT_APPLIED ] && [ "$exists" = 1 ]; then echo "ABORT: function exists but history lacks Phase 18; investigate (no repair)"; exit 2; fi
unresolved=0; marker_present && unresolved=1
if [ "$unresolved" = 1 ]; then
  echo "unresolved_run=yes ($MARKER)"
  run=$(marker_get run); path=$(marker_get path); base=$(marker_get baseline)
  [ "$path" = direct ] || path=pooler                              # an unreadable record is treated as the stricter case
  valid_baseline "$base" && SESS_BASE=$base                       # otherwise: no baseline, every open transaction counts
fi
if [ "$APPLY" != 1 ]; then
  [ "$new" = 0 ] && [ "$wr" = 0 ] && [ "$unresolved" = 1 ] && [ "$state" = NOT_APPLIED ] && { echo "Status only: UNCERTAIN - a recorded run has no committed result; nothing exposed now, a later COMMIT is not ruled out"; exit 5; }
fi
if [ "$APPLY" != 1 ]; then [ "$new" = 0 ] && [ "$wr" = 0 ] && { echo "Status only: nothing exposed (state=$state). This does NOT prove that no migration process is still running: check ps and re-run until the state is stable"; exit 0; }; echo "Status only: exposure present; re-run with --apply --confirm-target"; exit 1; fi
close_new_rpc; c=$?
echo "phase18_state=$PHASE18_STATE"
if [ $c -ne 0 ]; then echo "CRITICAL: could not verify the new RPC is closed or the Phase 18 state is certain (code $c; 5 = lock/session still active or history and RPC disagree)"; exit $c; fi
[ "$state" != NOT_APPLIED ] || echo "NOTE: Phase 18 is not applied; a migration process that is still alive could apply it later. Confirm none exists (ps) before any further step."
pending=$(drain_pending); echo "revoke_ts=$REVOKE_TS pending=$pending"
[ "$(write_rpc_exec_count)" = 0 ] || { echo "CRITICAL: stage/review write gate is not closed"; exit 3; }
[ "$pending" = "0" ] || { echo "WAIT: $pending pre-revoke transactions still open"; exit 4; }
if [ "$unresolved" = 1 ]; then
  proven=0; tree_proven "$run" && proven=1
  future_commit_excluded "$path" "$proven" "$BARRIER" "$PHASE18_STATE" || {
    echo "CRITICAL: UNCERTAIN - the recorded run cannot be proven finished (path=$path process_tree_proven=$proven). The record is kept; waiting does not release it. Do NOT run Stage B."; exit 5; }
  marker_clear
fi
echo "RECOVERED: new RPC closed, stage/review closed, drained"
