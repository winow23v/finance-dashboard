#!/usr/bin/env bash
# Approval C: apply ONLY 202612020001 after Phase 18 verification.
# --sec-preapplied: the owner applied SEC by hand earlier (history still lacks it); re-running it only records it.
# Usage: stage-b-sec.sh --p18-verified [--sec-preapplied] [--apply --confirm-target '<TARGET>']   Env: FIN_URL, WD_FULL
# Exit: 0 ok | 1 push failed | 2 guard abort (nothing changed) | 5 push result or recorded state uncertain
#       | 6 SEC IS recorded but the post-stage verification failed (no retry, next steps blocked)
set -uo pipefail
SD=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd); . "$SD/lib-guard.sh"
PRE=0; ARGS=(); for a in "$@"; do if [ "$a" = --sec-preapplied ]; then PRE=1; else ARGS+=("$a"); fi; done
parse_args ${ARGS[@]+"${ARGS[@]}"}; fin_guard; : "${WD_FULL:?}"; check_wd "$WD_FULL" 6; fin_confirm
[ "$P18" = 1 ] || { echo "ABORT: pass --p18-verified after reviewing the Phase 18 verification output"; exit 2; }
fin_connect_check
[ "$APPLY" != 1 ] || target_lock
require_resolved
CLI="npx --yes supabase@3.5.0"; export DO_NOT_TRACK=1
hist=$(Q -c "select string_agg(version,',' order by version) from supabase_migrations.schema_migrations") || exit 2
[ "$hist" = "202611210001,202611210002,202611230001,202611280001,202611300001" ] || { echo "ABORT: unexpected history"; exit 2; }
# Independent state checks (do not rely on the human flag alone).
state=$(Q -c "select (to_regclass('public.finance_annual_filing_observations') is not null)::int,
  (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('finance_stage_fundamentals','finance_review_fundamentals','finance_store_annual_filing') and (has_function_privilege('service_role',oid,'EXECUTE') or has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE'))),
  (select case when not coalesce(reloptions::text,'') like '%security_invoker%' then 0 when 'security_invoker=true' = any(reloptions)
      and not exists (select 1 from unnest(array['anon','authenticated','service_role']) r(n) where has_table_privilege(r.n, c.oid, 'select, insert, update, delete, truncate, references, trigger')
        or has_any_column_privilege(r.n, c.oid, 'select, insert, update, references') or has_function_privilege(r.n, 'public.rls_auto_enable()', 'execute'))
      and not exists (select 1 from pg_rewrite w join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = w.oid
        where w.ev_class = c.oid and d.refclassid = 'pg_class'::regclass and d.refobjid = 'auth.users'::regclass) then 1 else 2 end
    from pg_class c where c.oid='public.finance_published_fundamentals'::regclass)") || exit 2
[ "$state" = "1|0|$PRE" ] || { echo "ABORT: Phase 18 state check failed ($state; expected 1|0|$PRE: table present, write RPCs and the new RPC closed, SEC view state (0 not applied, 1 pre-applied with --sec-preapplied); if the new RPC is open run recover-phase18-rpc.sh)"; exit 2; }
# Re-verify Phase 18 from the database itself (read only): the operator flag and a local record are not evidence.
pre=$(Q -f "$SD/verify-after-phase18.sql" 2>&1) && printf '%s\n' "$pre" | grep -qx 'VERIFY_PHASE18|PASS' \
  || { printf '%s\n' "$pre"; echo "ABORT: the Phase 18 verification does not pass; nothing was changed"; exit 2; }
dry=$($CLI db push --remote="$FIN_CLI_URL" --dry-run --skip-vault --workdir "$WD_FULL" --output-format json 2>/dev/null 9>&- | grep '"migrations"' | tail -1)
python3 -I -c 'import json,sys; m=json.loads(sys.argv[1])["migrations"]; sys.exit(0 if m==["202612020001_finance_security_boundary.sql"] else 1)' "$dry" \
  || { echo "ABORT: dry-run is not exactly [202612020001]"; exit 2; }
echo "dry-run OK: exactly 202612020001 pending"
[ "$APPLY" = 1 ] || { echo "Dry run only (add --apply --confirm-target to apply)"; exit 0; }
$CLI db push --remote="$FIN_CLI_URL" --skip-vault --yes --workdir "$WD_FULL" 2>&1 9>&- | grep -E 'Applying|Error|Finished|DbPush' | cut -c1-240; rc=${PIPESTATUS[0]}
echo "push_exit=$rc"
hist=$(Q -c "select string_agg(version,',' order by version) from supabase_migrations.schema_migrations") || hist=
case $hist in *202612020001*) recorded=yes ;; '') recorded=unknown ;; *) recorded=no ;; esac
echo "sec_recorded=$recorded"
if [ "$recorded" = no ]; then
  echo "migration_applied=not-recorded (a lost history write can leave the schema changed; see the runbook)"
  [ "$rc" != 0 ] || { echo "CRITICAL: push reported success but SEC is not recorded"; record_state sec-uncertain; exit 5; }
  echo "STOP: push failed; keep the write gate closed; do not repair history"; exit 1
fi
post_verify sec verify-after-sec.sql 'VERIFY_SEC|PASS' -v gate=closed; v=$?
[ "$recorded" = yes ] || { echo "STOP: migration_applied=unknown; keep the write gate closed; do not re-run; report"; exit 5; }
[ $v -eq 0 ] || { echo "STOP: migration_applied=yes (SEC is recorded) verification=FAILED. Keep the write gate closed; do not re-run; do not reopen writes."; exit 6; }
[ "$rc" = "0" ] || { echo "STOP: push failed; keep the write gate closed; do not repair history"; exit 1; }
