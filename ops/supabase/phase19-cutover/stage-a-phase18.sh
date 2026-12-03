#!/usr/bin/env bash
# Approval B: apply ONLY 202611300001, then verify that the new RPC it creates is closed. Interruption-safe.
# Usage: stage-a-phase18.sh [--apply --confirm-target '<TARGET>']   Env: FIN_URL (no password; PGPASSWORD hidden prompt), WD_P18
# Never revokes or grants anything itself: an unexpected exposure is recorded, reported and left for a separately approved revoke.
# Exit: 0 ok | 1 push failed | 2 guard abort (nothing changed) | 3 CRITICAL new RPC was executable or cannot be verified | 4 drain pending
#       | 6 Phase 18 IS applied but the post-stage verification failed (no retry, next steps blocked)
#       | 5 commit state uncertain / migration process group not confirmed stopped | 130/143/129 interrupted (check ran; see output)
# If the process is killed with SIGKILL / power loss: run recover-phase18-rpc.sh --apply --confirm-target '<TARGET>' (see runbook).
set -uo pipefail
SD=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd); . "$SD/lib-guard.sh"
parse_args "$@"; fin_guard; : "${WD_P18:?}"; check_wd "$WD_P18" 5; fin_confirm; fin_connect_check
[ "$APPLY" != 1 ] || target_lock          # before the record check, so two runs cannot both pass it
require_resolved
python3 -I "$SD/supervise-migration.py" --check || { echo "ABORT: process-tree tracking is not available on this machine; nothing was started"; exit 2; }
CLI="npx --yes supabase@3.5.0"; export DO_NOT_TRACK=1
hist=$(Q -c "select string_agg(version,',' order by version) from supabase_migrations.schema_migrations") || exit 2
case $hist in
  "202611210001,202611210002,202611230001,202611280001") ;;
  *202612020001*) echo "ABORT: Phase 18 and SEC are already recorded in history; do not re-apply. recover-phase18-rpc.sh is not applicable after SEC; see gate-ctl.sh status"; exit 2 ;;
  *202611300001*) echo "ABORT: Phase 18 already recorded in history; run recover-phase18-rpc.sh (status/recovery), do not re-apply"; exit 2 ;;
  *) echo "ABORT: remote history is not exactly the first four"; exit 2 ;;
esac
[ "$(write_rpc_exec_count)" = "0" ] || { echo "ABORT: write gate is not closed"; exit 2; }
dry=$($CLI db push --remote="$FIN_CLI_URL" --dry-run --skip-vault --workdir "$WD_P18" --output-format json 2>/dev/null 9>&- | grep '"migrations"' | tail -1)
python3 -I -c 'import json,sys; m=json.loads(sys.argv[1])["migrations"]; sys.exit(0 if m==["202611300001_finance_filing_only.sql"] else 1)' "$dry" \
  || { echo "ABORT: dry-run is not exactly [202611300001]"; exit 2; }
echo "dry-run OK: exactly 202611300001 pending"
[ "$APPLY" = 1 ] || { echo "Dry run only (add --apply --confirm-target to apply)"; exit 0; }

SUP=; GRC=0; GROUP_OK=1; DONE=0; RELEASED=0; OUT=$(mktemp); t0=$(date -u +%FT%TZ)
release_run() { # releases this run's own record once; failing to do so is never success
  [ "$RELEASED" = 0 ] || return 0
  marker_clear "$RUN_ID" || { echo "CRITICAL: the record of this run could not be released (missing, damaged or not this run's). Do NOT run Stage B; report."; return 1; }
  RELEASED=1
}
finish_close() { # stop the migration process tree, then verify closure + drain; prints a CRITICAL banner on failure
  trap '' INT TERM HUP
  if [ -n "$SUP" ]; then kill -TERM "$SUP" 2>/dev/null; wait "$SUP" 2>/dev/null; SUP=; fi    # the supervisor stops its own tree
  [ -z "$SUPLOG" ] || cat "$SUPLOG" 2>/dev/null
  if tree_proven "$RUN_ID"; then GRC=0
  else # no proof: still stop the known process group, but never treat that as proof
    GRC=1; local g; g=$(migration_pgid); [ -z "$g" ] || [ "$g" = 0 ] || stop_group "$g"
  fi
  [ "$GROUP_OK" = 1 ] || GRC=1
  verify_new_rpc_closed; CLOSE_RC=$?
  [ $CLOSE_RC -ne 6 ] || { echo "CRITICAL: SEC appeared in history during Stage A; nothing further was written"; CLOSE_RC=5; }
  t1=$(date -u +%FT%TZ); echo "new_rpc_check: push_started=$t0 checked=$t1 new_rpc_api_exec=$API_EXEC"
  echo "phase18_state=$PHASE18_STATE migration_group_stopped=$([ $GRC = 0 ] && echo yes || echo NOT-CONFIRMED)"
  if anomaly_recorded; then
    echo "CRITICAL: finance_store_annual_filing was executable by an API role although Phase 18 closes it. Phase 18 is NOT accepted (new_rpc_api_exec=$API_EXEC)."
    echo "Do NOT run Stage B. The run stays recorded."
    record_state exposure
    [ "$API_EXEC" = 0 ] || emergency_exposure
    return 3
  fi
  if [ $CLOSE_RC -ne 0 ]; then
    echo "CRITICAL: finance_store_annual_filing may be executable by service_role, or the Phase 18 state is unknown (code $CLOSE_RC)."
    echo "Check with ./recover-phase18-rpc.sh (status, writes nothing), then stop and report. Do NOT run Stage B."
    record_state unverified
    return $CLOSE_RC
  fi
  if [ $GRC -ne 0 ]; then
    echo "CRITICAL: the whole migration process tree is not proven to have exited; a late COMMIT cannot be excluded. Do NOT run Stage B."
    echo "The run stays recorded as unresolved. Check 'ps -e -o pid,ppid,pgid,stat,args', then ./recover-phase18-rpc.sh (status)."
    return 5
  fi
  if ! future_commit_excluded "$MIG_PATH" 1 "$BARRIER" "$PHASE18_STATE"; then
    echo "CRITICAL: Phase 18 is not recorded, but a later COMMIT cannot be excluded on a $MIG_PATH connection. Do NOT run Stage B."
    echo "The run stays recorded as unresolved ($MARKER); report it. It is not released by waiting."
    return 5
  fi
  [ "$PHASE18_STATE" = applied ] || release_run || return 5    # proven: nothing was applied and nothing can apply it later
  echo "--- drain (txns that started before the closure check; must reach 0)"; pending=$(drain_pending); echo "pending=$pending checked_ts=$CHECK_TS"
  [ "$pending" = "0" ] || { echo "WAIT: $pending transactions from before the check still open; re-run drain-after-revoke.sql until 0, then recover-phase18-rpc.sh --apply; do not cancel sessions without approval"; return 4; }
  release_run || return 5
  return 0
}
on_signal() {
  local sig=$1; trap '' INT TERM HUP
  echo "SIGNAL $sig: stopping the migration process group, then checking the new RPC"
  [ -n "$SUP" ] || SUP=$(jobs -p 2>/dev/null | head -1)           # signal landed between fork and assignment
  DONE=1; finish_close; local c=$?
  rm -f "$OUT"
  [ $c -ne 0 ] && exit $c
  case $sig in INT) exit 130 ;; TERM) exit 143 ;; *) exit 129 ;; esac
}
on_exit() { # unexpected exit after the push started and no recovery ran yet
  local rc=$?
  if [ "$DONE" = 0 ] && [ "$APPLY" = 1 ]; then DONE=1; echo "EXIT before completion: stopping the migration group and checking the new RPC"; finish_close; local c=$?; rm -f "$OUT"; [ $c -ne 0 ] && exit $c; fi
  exit $rc
}
trap 'on_signal INT' INT; trap 'on_signal TERM' TERM; trap 'on_signal HUP' HUP; trap on_exit EXIT

SESS_BASE=$(session_snapshot) || { echo "ABORT: cannot observe the sessions of this role (query failed or state hidden)"; DONE=1; rm -f "$OUT"; exit 2; }
marker_create "$SESS_BASE" || { echo "ABORT: cannot record the run before the push (or a record already exists); nothing was started"; DONE=1; rm -f "$OUT"; exit 2; }
set -m                                                            # the supervisor gets its own group: terminal signals reach only this script
PGAPPNAME=finance-phase19-migration python3 -I "$SD/supervise-migration.py" --proof "$PROOF" --run "$RUN_ID" --log "$SUPLOG" \
  --kill-wait "${FIN_KILL_WAIT:-10}" -- $CLI db push --remote="$FIN_CLI_URL" --skip-vault --yes --workdir "$WD_P18" >"$OUT" 2>&1 9>&- &
SUP=$!; set +m
mypg=$(ps -o pgid= -p $$ | tr -d ' '); cpg=$(ps -o pgid= -p "$SUP" 2>/dev/null | tr -d ' ')
if [ -n "$cpg" ] && { [ "$cpg" != "$SUP" ] || [ "$cpg" = "$mypg" ]; }; then
  GROUP_OK=0; echo "CRITICAL: could not isolate the migration into its own process group (pgid=$cpg)"
  DONE=1; finish_close; exit 5
fi
wait "$SUP"; rc=$?; SUP=                                          # returns only after the supervisor has dealt with every descendant
grep -E 'Applying|Error|Finished|DbPush' "$OUT" | cut -c1-240; rm -f "$OUT"
DONE=1; finish_close; c=$?
echo "push_exit=$rc close_exit=$c"
if [ $c -ne 0 ]; then
  [ $c -eq 4 ] && [ "$rc" != "0" ] && { echo "STOP: push failed (and other transactions are still open); keep the write gate closed"; exit 1; }
  exit $c
fi
if [ "$rc" = "0" ] && [ "$PHASE18_STATE" != applied ]; then echo "CRITICAL: push reported success but phase18_state=$PHASE18_STATE"; exit 5; fi
if [ "$PHASE18_STATE" = applied ]; then
  post_verify phase18 verify-after-phase18.sql 'VERIFY_PHASE18|PASS' || {
    echo "STOP: migration_applied=yes (Phase 18 is committed and recorded) verification=FAILED. Keep the write gate closed; do not re-run; do NOT run Stage B."
    exit 6; }
else echo "migration_applied=no (phase18_state=$PHASE18_STATE)"; fi
[ "$rc" = "0" ] || { echo "STOP: push failed; investigate; keep the write gate closed (phase18_state=$PHASE18_STATE)"; exit 1; }
