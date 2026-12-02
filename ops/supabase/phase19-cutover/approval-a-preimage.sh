#!/usr/bin/env bash
# Approval A step 1 (READ-ONLY): record the pre-gate ACL preimage; require the verified original ACLs and current_user=postgres.
# Usage: approval-a-preimage.sh   Env: FIN_URL   Output: ~/finance-db-backups/phase19-preimage-<ts>/ (0700, never commit)
# Exit: 0 ok | 2 abort | 3 ACL/user differs from the verified original
set -uo pipefail
SD=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd); . "$SD/lib-guard.sh"
parse_args "$@"; fin_guard
umask 077; export PGOPTIONS='-c default_transaction_read_only=on'
Q() { psql "$FIN_URL" -X -qAt -v ON_ERROR_STOP=1 "$@"; }
dir="${PREIMAGE_ROOT:-$HOME/finance-db-backups}/phase19-preimage-$(date -u +%Y%m%dT%H%M%SZ)"; install -d -m 0700 "$dir" || exit 2
{ echo "target=$TARGET"
  Q -c "select 'server', version(), current_user, current_setting('statement_timeout'), current_setting('lock_timeout'), current_setting('track_functions')"
  Q -f "$SD/gate-status.sql"; echo '--- sessions'; Q -f "$SD/drain-check.sql"
  Q -c "select 'history', string_agg(version,',' order by version) from supabase_migrations.schema_migrations"
  Q -c "select 'counts', (select count(*) from public.finance_annual_filings),(select count(*) from public.finance_fundamental_snapshots),(select count(*) from public.finance_instruments),(select count(*) from public.finance_issuers),(select count(*) from public.finance_annual_accounts)"; } > "$dir/preimage.txt" 2>"$dir/preimage.err" || { echo "ABORT: read failed (see $dir/preimage.err)"; exit 2; }
cat "$dir/preimage.txt"
exp='{postgres=X/postgres,service_role=X/postgres}'
for f in 'finance_stage_fundamentals(jsonb)' 'finance_review_fundamentals(text,text,text)' 'finance_read_watchlist(uuid)'; do
  grep -Fxq "$f|$exp|t|f|f" "$dir/preimage.txt" || { echo "ABORT: ACL for $f differs from the verified original"; exit 3; }
done
grep -q '^server|.*|postgres|' "$dir/preimage.txt" || { echo "ABORT: current_user is not postgres"; exit 3; }
(cd "$dir" && sha256sum preimage.txt | tee preimage.sha256); echo "PREIMAGE_DIRECTORY=$dir"
