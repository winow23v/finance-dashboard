#!/usr/bin/env bash
# Explicit recovery after an interrupted or failed Phase 18 stage: verify that finance_store_annual_filing is closed; revoke ONLY it
# if it is unexpectedly executable. Not for use after Approval D (it refuses to touch the reopened state).
# Never applies, re-applies or repairs a migration and never touches history.
# Usage: recover-phase18-rpc.sh [--apply --confirm-target '<TARGET>']   (without --apply: read-only status)
# recovery_state: ABSENT | APPLIED | UNCERTAIN (end not proven, query failed, sessions unobservable or busy) | INCONSISTENT
# Exit: 0 closed/nothing to do | 1 status shows exposure (no --apply) | 2 guard abort or INCONSISTENT | 3 CRITICAL (incl. recorded ACL anomaly) | 4 drain pending | 5 UNCERTAIN
set -uo pipefail
SD=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd); . "$SD/lib-guard.sh"
parse_args "$@"; fin_guard; fin_confirm
fin_connect_check
[ "$APPLY" = 1 ] || export PGOPTIONS='-c default_transaction_read_only=on'     # status mode: every later session is read-only

unresolved=0; run=; path=pooler
if marker_present; then
  unresolved=1; echo "unresolved_run=yes ($MARKER)"
  run=$(marker_get run); base=$(marker_get baseline)
  [ "$(marker_get path)" != direct ] || path=direct                # an unreadable record is treated as the stricter case
  valid_baseline "$base" && SESS_BASE=$base                       # otherwise: no baseline, every open transaction counts
fi
fenced() { # can the recorded run no longer commit?
  [ "$unresolved" = 0 ] && return 0
  local proven=0; tree_proven "$run" && proven=1
  future_commit_excluded "$path" "$proven" "$BARRIER" "$PHASE18_STATE"
}
uncertain() { echo "recovery_state=UNCERTAIN"; echo "CRITICAL: UNCERTAIN - $1 Do NOT run Stage B."; exit "${2:-5}"; }
inconsistent() {
  echo "recovery_state=INCONSISTENT"
  echo "history_has_phase18_and_rpc_disagree: new_rpc_exists=$RPC_EXISTS new_rpc_api_exec=$API_EXEC history=$HISTORY"
  echo "ABORT: investigate manually (no repair, no re-apply; nothing was changed by this run)"; exit 2
}
check_history() { known_history || { echo "ABORT: unexpected migration history; investigate manually (no repair)"; exit 2; }; }

phase18_snapshot || uncertain "the state query failed."
check_history
if ! marker_present && approval_d_state; then
  echo "recovery_state=APPLIED"
  echo "Writes are already reopened (Approval D state: all three write RPCs service_role only). Nothing was changed."
  [ "$APPLY" != 1 ] && exit 0
  echo "ABORT: recovery would undo Approval D; use gate-ctl.sh if writes must be closed"; exit 2
fi

if [ "$APPLY" != 1 ]; then                                          # read-only: one barrier probe, then one snapshot
  FIN_LOCK_WAIT=1 FIN_SESSION_WAIT=1 migration_barrier
  phase18_snapshot || uncertain "the state query failed."
  check_history
  wr=$(write_rpc_exec_count) || uncertain "the write gate could not be read."
  case $PHASE18_STATE in
    inconsistent) st=INCONSISTENT ;;
    applied) st=APPLIED; [ "$BARRIER" = ok ] || st=UNCERTAIN ;;
    *) st=ABSENT; { [ "$BARRIER" = ok ] && fenced; } || st=UNCERTAIN ;;
  esac
  echo "recovery_state=$st"
  echo "phase18_state=$PHASE18_STATE barrier=$BARRIER new_rpc_exists=$RPC_EXISTS new_rpc_api_exec=$API_EXEC stage_review_api_exec=$wr"
  ! anomaly_recorded || echo "acl_anomaly=recorded (Phase 18 is not accepted)"
  if [ "$API_EXEC" != 0 ] || [ "$wr" != 0 ]; then echo "Status only: exposure present; re-run with --apply --confirm-target"; exit 1; fi
  ! anomaly_recorded || { echo "Status only: closed now, but an unexpected exposure was recorded; stop and report"; exit 3; }
  case $st in
    INCONSISTENT) echo "Status only: investigate manually (no repair)"; exit 2 ;;
    UNCERTAIN) echo "Status only: UNCERTAIN - nothing exposed right now; a later COMMIT or an unfinished transaction is not ruled out"; exit 5 ;;
  esac
  echo "Status only: nothing exposed. This does NOT prove that no migration process runs elsewhere (the run record is local to this machine)"
  [ "$unresolved" = 0 ] || echo "A run record remains; run with --apply to verify the drain and release it"
  exit 0
fi

migration_barrier                                                   # classify only AFTER waiting for the migration
phase18_snapshot || uncertain "the state query failed."
check_history
[ "$PHASE18_STATE" != inconsistent ] || inconsistent

for pass in 1 2 3; do
  verify_new_rpc_closed; c=$?
  echo "phase18_state=$PHASE18_STATE"
  [ "$PHASE18_STATE" != inconsistent ] || inconsistent
  [ $c -eq 0 ] || { [ $c -eq 3 ] && anomaly_recorded && [ "$API_EXEC" = 0 ] && [ -n "$CHECK_TS" ]; } || uncertain "could not verify the new RPC is closed or the Phase 18 state is certain (code $c; 5 = lock/session still active or history and RPC disagree)." $c
  closed_state=$PHASE18_STATE
  pending=$(drain_pending) || uncertain "the drain query failed."
  echo "checked_ts=$CHECK_TS pending=$pending"
  wr=$(write_rpc_exec_count) || uncertain "the write gate could not be read."
  phase18_snapshot || uncertain "the final state query failed."     # re-check state and effective ACL after everything
  check_history
  [ "$PHASE18_STATE" = "$closed_state" ] && [ "$API_EXEC" = 0 ] && break
  echo "state changed during recovery ($closed_state -> $PHASE18_STATE); closing again"
  [ "$pass" != 3 ] || uncertain "the state keeps changing."
done
if [ "$PHASE18_STATE" = applied ]; then echo "recovery_state=APPLIED"
elif fenced; then echo "recovery_state=ABSENT"
else uncertain "the recorded run cannot be proven finished (path=$path). The record is kept; waiting or an idle database does not release it."
fi
[ "$wr" = 0 ] || { echo "CRITICAL: stage/review write gate is not closed"; exit 3; }
[ "$pending" = "0" ] || { echo "WAIT: $pending transactions from before the check still open"; exit 4; }
if anomaly_recorded; then                                         # closed now is not the same as an accepted migration
  echo "CRITICAL: the new RPC is closed now, but it was unexpectedly executable. Phase 18 is NOT accepted. The record is kept; do NOT run Stage B; report."
  exit 3
fi
if [ "$unresolved" = 1 ]; then marker_clear || uncertain "the run record could not be removed."
elif [ "$PHASE18_STATE" = absent ]; then
  echo "NOTE: Phase 18 is not applied and no push is recorded on this machine. This does not prove that none runs elsewhere; confirm that before any further step."
  echo "CHECKED: nothing to close, stage/review closed, drained"; exit 0
fi
echo "RECOVERED: new RPC closed, stage/review closed, drained"
