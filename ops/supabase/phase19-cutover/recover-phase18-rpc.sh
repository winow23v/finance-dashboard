#!/usr/bin/env bash
# Explicit recovery after an interrupted or failed Phase 18 stage: verify that finance_store_annual_filing is closed.
# --apply alone NEVER writes to the database (every session is read only); it only verifies and releases a local run record.
# Revoking an unexpected grant needs a separate approval: --revoke-exposed --confirm-revoke '<function>@<TARGET>'; only that
# function is revoked. After SEC is recorded it writes nothing unless a valid unresolved run record exists for this
# target; a damaged record after SEC refuses everything. Later ACL problems belong to a separately approved maintenance procedure.
# Never applies, re-applies or repairs a migration and never touches history.
# Usage: recover-phase18-rpc.sh [--apply --confirm-target '<TARGET>' [--revoke-exposed --confirm-revoke 'public.finance_store_annual_filing(jsonb)@<TARGET>']]
#        (without --apply: read-only status)
# recovery_state: ABSENT | APPLIED | UNCERTAIN (end not proven, query failed, sessions unobservable or busy) | INCONSISTENT
#                 | POST_SEC (SEC recorded, no unresolved run: recovery does not apply)
# Exit: 0 closed/nothing to do | 1 status shows exposure (no --apply) | 2 guard abort or INCONSISTENT | 3 CRITICAL (incl. recorded ACL anomaly) | 4 drain pending | 5 UNCERTAIN
set -uo pipefail
SD=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd); . "$SD/lib-guard.sh"
ALLOW_REVOKE=1; parse_args "$@"; fin_guard; fin_confirm
if [ "$REVOKE" = 1 ] || [ -n "$CONFIRM_REVOKE" ]; then
  [ "$REVOKE" = 1 ] && [ "$APPLY" = 1 ] && [ "$CONFIRM_REVOKE" = "$RPC_SIG@$TARGET" ] \
    || { echo "ABORT: revoking needs --apply, --revoke-exposed and --confirm-revoke '$RPC_SIG@$TARGET'; nothing was changed"; exit 2; }
  REVOKE_APPROVED=1; echo "REVOKE APPROVED for $RPC_SIG on $TARGET (only if it is unexpectedly executable)"
fi
fin_connect_check
[ "$REVOKE_APPROVED" = 1 ] || export PGOPTIONS='-c default_transaction_read_only=on'     # every later session is read-only
[ "$APPLY" != 1 ] || target_lock                      # the record is read, changed and released under the lock

unresolved=0; damaged=0; run=; path=pooler
if marker_present; then
  unresolved=1; echo "unresolved_run=yes ($MARKER)"
  if marker_valid; then
    run=$(marker_get run); path=$(marker_get path); SESS_BASE=$(marker_get baseline); use_run "$run"
  else                                                             # stricter case: pooler path, no baseline, never released
    damaged=1; echo "WARNING: the run record is damaged; it is not edited or released by tooling. Report it."
  fi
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
  echo "ABORT: investigate manually (no repair, no re-apply; nothing was changed by this run)"
  if [ "$API_EXEC" != 0 ]; then record_state exposure-inconsistent; emergency_exposure; fi
  exit 2
}
check_history() { known_history || { echo "ABORT: unexpected migration history; investigate manually (no repair)"; exit 2; }; }

phase18_snapshot || uncertain "the state query failed."
check_history
stage_changed() { echo "ABORT: the cutover stage changed during recovery (SEC); stopping without further writes. Run status again."; exit 2; }
! sec_in_history || SEC_EXPECTED=1

if [ "$SEC_EXPECTED" = 1 ] && { [ "$unresolved" = 0 ] || [ "$damaged" = 1 ]; }; then     # read-only from here to the exit
  export PGOPTIONS='-c default_transaction_read_only=on'
  if [ "$damaged" = 1 ]; then
    echo "ABORT: SEC is applied and the run record is damaged; nothing was changed. Investigate manually and report."; exit 2
  fi
  [ "$PHASE18_STATE" != inconsistent ] || inconsistent
  cx=$(client_rpc_exec_count) || uncertain "the write RPC privileges could not be read."
  echo "recovery_state=POST_SEC"
  echo "phase18_state=$PHASE18_STATE new_rpc_exists=$RPC_EXISTS new_rpc_api_exec=$API_EXEC client_role_write_rpcs=$cx"
  echo "SEC is applied and no unresolved run is recorded: Phase 18 recovery is not applicable after SEC and changes nothing. A service_role grant made by Approval D is expected."
  [ "$cx" = 0 ] || echo "CRITICAL: anon/authenticated can execute a write RPC. This tool does not handle it: report and use a separately approved operations maintenance procedure."
  if [ "$APPLY" = 1 ]; then echo "ABORT: recovery is not applicable after SEC; nothing was changed"; exit 2; fi
  [ "$cx" = 0 ] || exit 1
  exit 0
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
  if [ "$API_EXEC" != 0 ] || [ "$wr" != 0 ]; then
    echo "Status only: exposure present; nothing was changed"
    [ "$API_EXEC" = 0 ] || emergency_exposure
    [ "$wr" = 0 ] || echo "CRITICAL: stage/review write gate is not closed; this tool does not change it. Report."
    exit 1
  fi
  ! anomaly_recorded || { echo "Status only: closed now, but an unexpected exposure was recorded; stop and report"; exit 3; }
  [ "$damaged" = 0 ] || { echo "Status only: nothing exposed right now, but the run record is damaged; stop and report"; exit 5; }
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
stage_unchanged || stage_changed
[ "$PHASE18_STATE" != inconsistent ] || inconsistent

for pass in 1 2 3; do
  verify_new_rpc_closed; c=$?
  [ $c -ne 6 ] || stage_changed
  echo "phase18_state=$PHASE18_STATE"
  [ "$PHASE18_STATE" != inconsistent ] || inconsistent
  if [ $c -eq 3 ] && [ "$REVOKE_APPROVED" != 1 ] && [[ $API_EXEC =~ ^[1-9] ]]; then
    echo "recovery_state=EXPOSED_NOT_REVOKED"; record_state exposure; emergency_exposure; exit 3
  fi
  [ $c -eq 0 ] || { [ $c -eq 3 ] && anomaly_recorded && [ "$API_EXEC" = 0 ] && [ -n "$CHECK_TS" ]; } || uncertain "could not verify the new RPC is closed or the Phase 18 state is certain (code $c; 5 = lock/session still active or history and RPC disagree)." $c
  closed_state=$PHASE18_STATE
  pending=$(drain_pending) || uncertain "the drain query failed."
  echo "checked_ts=$CHECK_TS pending=$pending"
  wr=$(write_rpc_exec_count) || uncertain "the write gate could not be read."
  phase18_snapshot || uncertain "the final state query failed."     # re-check state and effective ACL after everything
  check_history
  stage_unchanged || stage_changed
  [ "$PHASE18_STATE" = "$closed_state" ] && [ "$API_EXEC" = 0 ] && break
  echo "state changed during recovery ($closed_state -> $PHASE18_STATE); checking again"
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
[ "$damaged" = 0 ] || uncertain "the run record is damaged and is not released by tooling."
if [ "$unresolved" = 1 ]; then marker_clear "$run" || uncertain "the run record could not be removed."
elif [ "$PHASE18_STATE" = absent ]; then
  echo "NOTE: Phase 18 is not applied and no push is recorded on this machine. This does not prove that none runs elsewhere; confirm that before any further step."
  echo "CHECKED: nothing to close, stage/review closed, drained"; exit 0
fi
echo "RECOVERED: new RPC closed, stage/review closed, drained"
