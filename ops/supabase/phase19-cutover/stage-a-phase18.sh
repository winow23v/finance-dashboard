#!/usr/bin/env bash
# Approval B: apply ONLY 202611300001, then immediately close the new RPC.
# Usage: stage-a-phase18.sh [--apply --confirm-target '<TARGET>']   Env: FIN_URL (no password; PGPASSWORD hidden prompt), WD_P18
# Exit: 0 ok | 1 push failed | 2 guard abort (nothing changed) | 3 CRITICAL revoke failed | 4 drain pending
set -uo pipefail
SD=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd); . "$SD/lib-guard.sh"
parse_args "$@"; fin_guard; : "${WD_P18:?}"; check_wd "$WD_P18" 5; fin_confirm
CLI="npx --yes supabase@3.5.0"; export DO_NOT_TRACK=1
Q() { psql "$FIN_URL" -X -qAt -v ON_ERROR_STOP=1 "$@"; }
hist=$(Q -c "select string_agg(version,',' order by version) from supabase_migrations.schema_migrations") || exit 2
[ "$hist" = "202611210001,202611210002,202611230001,202611280001" ] || { echo "ABORT: remote history is not exactly the first four"; exit 2; }
open=$(Q -c "select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('finance_stage_fundamentals','finance_review_fundamentals') and has_function_privilege('service_role',oid,'EXECUTE')") || exit 2
[ "$open" = "0" ] || { echo "ABORT: write gate is not closed ($open RPC still executable)"; exit 2; }
dry=$($CLI db push --remote="$FIN_URL" --dry-run --skip-vault --workdir "$WD_P18" --output-format json 2>/dev/null | grep '"migrations"' | tail -1)
python3 -I -c 'import json,sys; m=json.loads(sys.argv[1])["migrations"]; sys.exit(0 if m==["202611300001_finance_filing_only.sql"] else 1)' "$dry" \
  || { echo "ABORT: dry-run is not exactly [202611300001]"; exit 2; }
echo "dry-run OK: exactly 202611300001 pending"
[ "$APPLY" = 1 ] || { echo "Dry run only (add --apply --confirm-target to apply)"; exit 0; }
t0=$(date -u +%FT%TZ)
$CLI db push --remote="$FIN_URL" --skip-vault --yes --workdir "$WD_P18" 2>&1 | grep -E 'Applying|Error|Finished|DbPush' | cut -c1-240; rc=${PIPESTATUS[0]}
rv=1; revoke_ts=
for i in 1 2 3 4 5; do
  if out=$(Q -f "$SD/gate-close-after-phase18-safe.sql" 2>&1); then rv=0; revoke_ts=$(printf '%s\n' "$out" | tail -1); break; fi
  sleep 1
done
t1=$(date -u +%FT%TZ)
echo "push_exit=$rc revoke_exit=$rv exposure_window_upper_bound: push_started=$t0 revoke_done=$t1"
still=$(Q -c "select count(*) from pg_proc where pronamespace='public'::regnamespace and proname='finance_store_annual_filing' and has_function_privilege('service_role',oid,'EXECUTE')" 2>/dev/null || echo unknown)
if [ "$rv" != "0" ] || [ "$still" != "0" ]; then
  echo "CRITICAL: finance_store_annual_filing may still be executable by service_role (still=$still)."
  echo "Run NOW:  psql \"\$FIN_URL\" -f $SD/gate-close-after-phase18-safe.sql   Then stop and report."
  exit 3
fi
echo "--- drain (txns that started before the revoke; must reach 0 before verification)"
pending=$(Q -v revoke_ts="'$revoke_ts'" -f "$SD/drain-after-revoke.sql" | tee /dev/stderr | tail -1)
echo "revoke_ts=$revoke_ts"
[ "$pending" = "0" ] || echo "WAIT: $pending pre-revoke transactions still open. Re-run drain-after-revoke.sql until 0; do not cancel sessions without approval."
Q -f "$SD/verify-after-phase18.sql"
[ "$rc" = "0" ] || { echo "STOP: push failed; investigate; keep the write gate closed"; exit 1; }
[ "$pending" = "0" ] || exit 4
