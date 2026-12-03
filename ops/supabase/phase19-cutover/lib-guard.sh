# Sourced by the cutover scripts (never executed directly). Requires SD = this directory.
# Guards: file integrity, strict connection normalisation, effective-target confirmation, pinned migrations,
# the interruption-safe check that the RPC created by Phase 18 stayed closed, and the durable "unresolved migration" record.
PINS='17c0b2341175e5dd9adbaf7462646d75f5e4fe7ee08f3d064d4245d8aa6b194e  202611210001_finance_members.sql
ed54351f8f04a6df33040c95bec9030337c3c7049e6106334cf29ab49f1c78c8  202611210002_finance_member_service_grants.sql
7676f4e04b5bdfb44673f86cdbba771b748092c1529657b7ff159410f3d27a0c  202611230001_finance_member_watchlist.sql
4eb4abc4fa2e82457e317655691346b05513c06088ec185b7e4e59bf39eb0f80  202611280001_finance_storage.sql
1b2e8e9a2d701d7aaf493aadcfa79bc1c34181988115d4bfb7fd558cb157dfa8  202611300001_finance_filing_only.sql
09d41caa5ea3907c25d991880277f6101983dfcd3f804c952f303711c36b5c96  202612020001_finance_security_boundary.sql'

parse_args() {
  APPLY=0; CONFIRM=; P18=0; PREIMAGE=; REVOKE=0; CONFIRM_REVOKE=
  while [ $# -gt 0 ]; do
    case $1 in
      --apply) APPLY=1 ;;
      --confirm-target) CONFIRM=${2:-}; shift ;;
      --p18-verified) P18=1 ;;
      --preimage) PREIMAGE=${2:-}; shift ;;
      --revoke-exposed|--confirm-revoke)                          # only the recovery script may be told to revoke
        [ "${ALLOW_REVOKE:-0}" = 1 ] || { echo "ABORT: unknown argument"; exit 2; }
        if [ "$1" = --revoke-exposed ]; then REVOKE=1; else CONFIRM_REVOKE=${2:-}; shift; fi ;;
      *) echo "ABORT: unknown argument"; exit 2 ;;
    esac; shift
  done
  # Approval flags are command-line only. Environment values are ignored on purpose.
}

Q() { psql -X -qAt -w -v ON_ERROR_STOP=1 "$@"; }

fin_guard() {
  [ -n "${FIN_URL:-}" ] || { echo "ABORT: FIN_URL is not set"; exit 2; }
  (cd "$SD" && sha256sum -c CUTOVER-SHA256SUMS --quiet) >/dev/null 2>&1 \
    || { echo "ABORT: cutover files differ from CUTOVER-SHA256SUMS"; exit 2; }
  local norm rc
  norm=$(python3 -I "$SD/normalize-target.py" "$FIN_URL" 2>&1); rc=$?
  if [ $rc -ne 0 ]; then
    echo "ABORT: connection URL rejected ($(printf '%s' "$norm" | tr -dc 'A-Za-z0-9:_-' | cut -c1-40))"; exit 2   # reason code only, never the URL
  fi
  IFS='|' read -r MODE FHOST FPORT FUSER FDB FSSL FROLE <<<"$norm"
  [ -n "$FROLE" ] || { echo "ABORT: connection URL rejected (role)"; exit 2; }
  # The clients receive ONLY these values. Every other inherited PG* setting (PGHOSTADDR, PGSERVICE,
  # PGSERVICEFILE, PGSYSCONFDIR, PGOPTIONS, PGPASSFILE, ...) is dropped; PGPASSWORD is the only credential channel.
  local v keep_cert=
  [ "$FSSL" = verify-full ] && keep_cert=${PGSSLROOTCERT:-}
  for v in $(compgen -e | grep '^PG' || true); do [ "$v" = PGPASSWORD ] || unset "$v"; done
  if [ "$FSSL" = verify-full ]; then
    [ -n "$keep_cert" ] && [ -f "$keep_cert" ] || { echo "ABORT: verify-full needs PGSSLROOTCERT pointing to the CA file"; exit 2; }
    export PGSSLROOTCERT=$keep_cert
  fi
  export PGHOST=$FHOST PGPORT=$FPORT PGUSER=$FUSER PGDATABASE=$FDB PGSSLMODE=$FSSL \
         PGCONNECT_TIMEOUT=15 PGAPPNAME=finance-phase19-cutover PGGSSENCMODE=disable PGPASSFILE=/dev/null
  if [ "$MODE" = production ]; then FIN_CLI_URL="postgresql://$FUSER@$FHOST:$FPORT/$FDB?sslmode=$FSSL"
  else FIN_CLI_URL="postgresql://$FUSER@localhost:$FPORT/$FDB?host=$FHOST&sslmode=disable"; fi
  TARGET="$FUSER@$FHOST:$FPORT/$FDB"
  echo "MODE=$MODE TARGET=$TARGET EXPECTED_DB_ROLE=$FROLE"
  state_paths
  [ "$FSSL" != require ] || echo "NOTE: sslmode=require encrypts but does not authenticate the server; prefer verify-full with the Supabase CA (see runbook)."
}

fin_confirm() {
  [ "$APPLY" = 1 ] || return 0
  [ "$CONFIRM" = "$TARGET" ] || { echo "ABORT: --apply needs --confirm-target equal to the TARGET printed above"; exit 2; }
}

# Prove the live connection matches the confirmed target (user, database, and TLS in use for TCP).
fin_connect_check() {
  local r
  r=$(Q -c "select current_user||'|'||session_user||'|'||current_database()||'|'||coalesce((select ssl::text from pg_stat_ssl where pid=pg_backend_pid()),'null')") \
    || { echo "ABORT: cannot connect to the target"; exit 2; }
  # The login user (pooler: postgres.<ref>) is not the database role; compare the role with the one fixed by the validated form.
  [ "${r%|*}" = "$FROLE|$FROLE|$FDB" ] || { echo "ABORT: connected role/database differs from the confirmed target (expected role $FROLE)"; exit 2; }
  if [ "$MODE" = production ] && [ "${r##*|}" != true ]; then echo "ABORT: the connection is not using TLS"; exit 2; fi
}

check_wd() { # dir, number of pinned migrations that must be present (and nothing else)
  local dir=$1 n=$2 want have
  want=$(printf '%s\n' "$PINS" | head -n "$n" | awk '{print $2}')
  have=$(ls "$dir/supabase/migrations" 2>/dev/null)
  [ "$want" = "$have" ] || { echo "ABORT: work directory must contain exactly the first $n pinned migrations"; exit 2; }
  printf '%s\n' "$PINS" | head -n "$n" | (cd "$dir/supabase/migrations" && sha256sum -c --quiet) >/dev/null 2>&1 \
    || { echo "ABORT: migration checksum mismatch"; exit 2; }
}

# --- Durable record of a migration whose end is not yet proven --------------------------------------------
# Written BEFORE a push, removed only on positive evidence. No credentials: run id, time, connection path, transaction ids.
# The location is fixed (an override would be a bypass). It is local to this machine and OS user.
state_paths() {
  local id=$FHOST:$FPORT/$FDB ref
  MIG_PATH=direct
  if [ "$MODE" = production ]; then
    case $FHOST in *.pooler.supabase.com) MIG_PATH=pooler; ref=${FUSER#postgres.} ;; *) ref=${FHOST#db.}; ref=${ref%.supabase.co} ;; esac
    id=$ref                                                       # pooler and direct URLs of one project share the record
  fi
  local key; key=$(printf '%s' "$MODE:$id" | sha256sum | cut -c1-32)
  STATE_DIR=$HOME/.finance-phase19-state; STATE_KEY=$key; MARKER=$STATE_DIR/$key.unresolved; LOCK=$STATE_DIR/$key.lock; VFAIL=$STATE_DIR/$key.verify-failed
  RUN_ID=; PROOF=; SUPLOG=                       # set only for a run this process created (marker_create) or recovers (use_run)
}
# Evidence is per run, so creating, supervising or releasing one run can never touch another run's files.
use_run() { RUN_ID=$1; PROOF=$STATE_DIR/$STATE_KEY.$1.proof; SUPLOG=$STATE_DIR/$STATE_KEY.$1.supervisor.log; }
# One writing cutover command per target (Stage A, Stage B, recovery --apply, gate reopening) on this machine and OS user, held
# until that script exits. Status, dry runs, gate closing and everything outside these cutover scripts never take it. The lock
# file is never removed. Pass 9>&- to long-lived children so that a surviving migration process does not keep the lock.
target_lock() {
  command -v flock >/dev/null 2>&1 || { echo "ABORT: flock is not available; nothing was started"; exit 2; }
  (umask 077; mkdir -p "$STATE_DIR" 2>/dev/null) && chmod 700 "$STATE_DIR" && [ ! -L "$LOCK" ] && (umask 077; : >>"$LOCK") 2>/dev/null \
    && exec 9>>"$LOCK" || { echo "ABORT: cannot open the cutover lock in $STATE_DIR; nothing was started"; exit 2; }
  flock -n 9 || { echo "ABORT: another cutover command for this target is running on this machine; nothing was started"; exit 2; }
}
marker_present() { [ -e "$MARKER" ] || [ -L "$MARKER" ]; }
marker_get() { sed -n "s/^$1=//p" "$MARKER" 2>/dev/null | head -1; }
# A usable record is a private regular file of this user holding exactly the fields marker_create writes (plus anomaly lines).
# Anything else is damaged: it still blocks (marker_present) and tooling never edits or releases it.
marker_valid() {
  local mode k
  [ -f "$MARKER" ] && [ ! -L "$MARKER" ] && [ -O "$MARKER" ] || return 1
  mode=$(stat -c %a "$MARKER" 2>/dev/null) && (( (8#$mode & 8#077) == 0 )) || return 1
  for k in 'run=[0-9]{8}T[0-9]{6}Z-[0-9]+-[0-9]+' 'created=.+' 'path=(direct|pooler)' 'baseline=[0-9./,]*'; do
    [ "$(grep -c "^${k%%=*}=" "$MARKER" 2>/dev/null)" = 1 ] && grep -qE "^$k\$" "$MARKER" || return 1
  done
  ! grep -qvE '^(run|created|path|baseline)=|^acl_anomaly=1$' "$MARKER" && valid_baseline "$(marker_get baseline)"
}
# The record is the exclusive claim. It is written completely to a temporary file and hard-linked into place: the link fails if
# anything already sits there, nobody ever sees a partial record, and a loser removes nothing but its own temporary file.
marker_create() { # baseline -> on success only, sets RUN_ID/PROOF/SUPLOG; fails if a record already exists
  local run tmp
  run=$(date -u +%Y%m%dT%H%M%SZ)-$$-$RANDOM
  (umask 077; mkdir -p "$STATE_DIR") && chmod 700 "$STATE_DIR" || return 1
  tmp=$STATE_DIR/$STATE_KEY.$run.new
  (umask 077; set -C; printf 'run=%s\ncreated=%s\npath=%s\nbaseline=%s\n' "$run" "$(date -u +%FT%TZ)" "$MIG_PATH" "$1" >"$tmp") 2>/dev/null || return 1
  sync "$tmp" && ln -T "$tmp" "$MARKER" 2>/dev/null || { rm -f "$tmp"; return 1; }
  rm -f "$tmp"; use_run "$run"
  sync "$STATE_DIR"
}
# Releases only the valid record of exactly that run, with that run's own evidence.
marker_clear() { # run id
  [ -n "${1:-}" ] && marker_valid && [ "$(marker_get run)" = "$1" ] || return 1
  use_run "$1"
  rm -f "$MARKER" "$PROOF" "$PROOF.tmp" "$SUPLOG" && sync "$STATE_DIR"
}
require_resolved() {
  if [ -e "$VFAIL" ] || [ -L "$VFAIL" ]; then
    echo "ABORT: a post-stage verification failed or did not finish ($VFAIL). Nothing was changed."
    echo "Keep the write gate closed. Do NOT re-run a stage or reopen writes; report. Tooling never clears this record."
    exit 2
  fi
  marker_present || return 0
  echo "ABORT: an unresolved Phase 18 migration run is recorded on this machine ($MARKER)."
  ! anomaly_recorded || echo "The record holds an unexpected-ACL finding: Phase 18 is not accepted; report it."
  echo "Run recover-phase18-rpc.sh (status, then --apply). Do NOT re-apply, run Stage B or reopen the write gate."
  exit 2
}
# An API role could execute the new RPC although the migration closes it. Recorded BEFORE revoking and never cleared by tooling:
# revoking afterwards does not make that migration run acceptable.
# ACL_ANOMALY keeps the finding for THIS run even if the file cannot be written (an inherited environment value is overwritten).
ACL_ANOMALY=0
# Revoking is a separately approved action. Only recover-phase18-rpc.sh sets this, after checking its own two flags; an
# inherited environment value is overwritten here.
REVOKE_APPROVED=0
RPC_SIG='public.finance_store_annual_filing(jsonb)'
anomaly_recorded() { [ "$ACL_ANOMALY" = 1 ] || [ "$(marker_get acl_anomaly)" = 1 ]; }
record_anomaly() {
  ACL_ANOMALY=1
  if marker_present; then                                          # never write into a damaged record or another run's record
    marker_valid && { [ -z "$RUN_ID" ] || [ "$(marker_get run)" = "$RUN_ID" ]; } || return 1
  else marker_create "" || return 1; fi
  [ "$(marker_get acl_anomaly)" != 1 ] || return 0
  printf 'acl_anomaly=1\n' >>"$MARKER" && sync "$MARKER" "$STATE_DIR"
}
# --- Local state reports (private files, no credentials; the database is only read) ---------------------------
record_state() { # kind -> history and the effective write-RPC ACLs (the write gate) as seen now
  local f=$STATE_DIR/$STATE_KEY.$1.$(date -u +%Y%m%dT%H%M%SZ)-$$-$RANDOM.state
  if (umask 077; mkdir -p "$STATE_DIR" && {
        echo "kind=$1"; echo "recorded=$(date -u +%FT%TZ)"; echo "target=$TARGET"
        echo "history=$(Q -c "select string_agg(version,',' order by version) from supabase_migrations.schema_migrations" || echo UNREADABLE)"
        echo "write_rpc_acl: function|proacl|service_role|anon|authenticated"; Q -f "$SD/gate-status.sql" || echo UNREADABLE
      } >"$f") 2>/dev/null; then
    echo "--- state record: $f"; cat "$f"
  else echo "WARNING: the state could not be recorded; keep this output"; fi
}
emergency_exposure() { # prints only; never changes anything
  echo "EMERGENCY: $RPC_SIG is EXECUTABLE by an API role. NOTHING WAS REVOKED and the database was not changed."
  echo "Keep the write gate closed. Do NOT run Stage B, re-apply or reopen writes. Report this now."
  echo "Manual revoke, ONLY after the owner's separate approval for this target:"
  echo "  $SD/recover-phase18-rpc.sh --apply --confirm-target '$TARGET' --revoke-exposed --confirm-revoke '$RPC_SIG@$TARGET'"
  echo "If recovery reports INCONSISTENT it will not revoke. Then, with the same approval, as role postgres:"
  echo "  psql -X -v ON_ERROR_STOP=1 -v sec_expected=0 -f $SD/gate-close-after-phase18-safe.sql"
}
# --- Post-stage verification -----------------------------------------------------------------------------------
# A record exists from just before the verification until it PASSES. It survives a failed or killed verification, blocks
# Stage A, Stage B and gate reopening on this machine, and is never cleared or retried by tooling.
post_verify() { # label, sql file, PASS sentinel, extra psql arguments...
  local label=$1 file=$2 sentinel=$3 out rc kind; shift 3
  (umask 077; mkdir -p "$STATE_DIR" && printf 'stage=%s\nstarted=%s\nstatus=pending\n' "$label" "$(date -u +%FT%TZ)" >>"$VFAIL") 2>/dev/null \
    || echo "WARNING: the verification record could not be written"
  out=$(Q "$@" -f "$SD/$file" 2>&1); rc=$?
  printf '%s\n' "$out"
  if [ $rc -eq 0 ] && printf '%s\n' "$out" | grep -qx "$sentinel"; then
    rm -f "$VFAIL" || { echo "CRITICAL: the verification record could not be removed"; return 1; }
    echo "verify=PASS"; return 0
  fi
  kind=query-failed; case $out in *'VERIFY MISMATCH'*) kind=mismatch ;; esac
  printf 'status=failed\nreason=%s\npsql_exit=%s\n' "$kind" "$rc" >>"$VFAIL" 2>/dev/null
  echo "verify=FAIL reason=$kind psql_exit=$rc"
  record_state "verify-failed-$label"
  return 1
}

# --- Cutover stage --------------------------------------------------------------------------------------------
# Phase 18 recovery belongs to the stage BEFORE SEC. After SEC, Approval D may legitimately grant the new RPC, so an ACL alone
# no longer says whether it is an anomaly. SEC is read from HISTORY, which phase18_snapshot reads with the rest of the state.
# SEC_EXPECTED is the stage a run decided on (Stage A: always 0). A write is refused if the stage differs by then.
SEC_EXPECTED=0
sec_in_history() { case $HISTORY in *202612020001*) return 0 ;; *) return 1 ;; esac; }
stage_unchanged() { local now=0; ! sec_in_history || now=1; [ "$now" = "$SEC_EXPECTED" ]; }
client_rpc_exec_count() { # write RPCs that anon or authenticated (directly or through PUBLIC) can execute: never expected
  Q -c "select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('finance_stage_fundamentals','finance_review_fundamentals','finance_store_annual_filing') and (has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE'))"
}
tree_proven() { # run id -> true only if the supervisor recorded that every descendant of THAT run exited
  [ -n "$1" ] && grep -q "^run=$1 result=proven " "$PROOF" 2>/dev/null
}
migration_pgid() { [ -z "$RUN_ID" ] || sed -n "s/^run=$RUN_ID result=[a-z]* pgid=\([0-9]*\).*/\1/p" "$PROOF" 2>/dev/null | head -1; }
# future_commit_excluded PATH TREE_PROVEN BARRIER STATE: can the recorded run still COMMIT?
#   applied: history row and RPC are committed, so the same migration cannot commit again.
#   absent: only if the whole local process tree is proven gone, the database barrier passed AND no pooler can still hold
#           statements of the dead client (real Supavisor behaviour is UNVERIFIED, so a pooler path is never excluded).
future_commit_excluded() {
  [ "$4" = applied ] && return 0
  [ "$4" = absent ] && [ "$1" = direct ] && [ "$2" = 1 ] && [ "$3" = ok ]
}

# --- Interruption-safe closure of finance_store_annual_filing (granted by the Phase 18 migration) ---
write_rpc_exec_count() { # stage/review/new RPC: any API role may execute
  Q -c "select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('finance_stage_fundamentals','finance_review_fundamentals') and (has_function_privilege('service_role',oid,'EXECUTE') or has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE'))"
}
wait_migration_lock_release() { # Phase 18 holds ACCESS EXCLUSIVE on the snapshot table from its start until COMMIT/rollback
  local i n
  for i in $(seq 1 "${FIN_LOCK_WAIT:-60}"); do
    n=$(Q -c "select count(*) from pg_locks where locktype='relation' and relation='public.finance_fundamental_snapshots'::regclass and mode='AccessExclusiveLock' and granted and pid<>pg_backend_pid()") || n=x
    [ "$n" = 0 ] && return 0
    sleep 1
  done
  return 1
}
# ---- migration process-group supervision -------------------------------------------------------------------
# The CLI is started as the leader of its OWN process group (set -m), so npx/npm wrappers and the real CLI share one PGID that
# is never ours. A group has live members if any non-zombie process carries that PGID.
group_alive() { ps -e -o pgid=,stat= 2>/dev/null | awk -v g="$1" '$1==g && $2 !~ /^Z/ {f=1} END{exit !f}'; }
# stop_group PGID: TERM, wait, KILL, wait. Refuses (rc 1) unless the id is numeric, > 1, not our own/parent group and every member
# is owned by this user. Never kills by name. rc 0 = no live member remains; rc 1 = could not be confirmed.
stop_group() {
  local g=${1:-} i own par
  case $g in ''|*[!0-9]*) return 1 ;; esac
  [ "$g" -gt 1 ] || return 1
  own=$(ps -o pgid= -p $$ 2>/dev/null | tr -d ' '); par=$(ps -o pgid= -p "$PPID" 2>/dev/null | tr -d ' ')
  [ "$g" != "$own" ] && [ "$g" != "$par" ] || { echo "REFUSED: the migration group equals this script's own group"; return 1; }
  ps -e -o pgid=,uid= | awk -v g="$g" -v u="$(id -u)" '$1==g && $2!=u {bad=1} END{exit bad}' || { echo "REFUSED: group has a member of another user"; return 1; }
  group_alive "$g" || return 0
  kill -TERM -- "-$g" 2>/dev/null
  for i in $(seq 1 $(( ${FIN_KILL_WAIT:-10} * 5 ))); do group_alive "$g" || return 0; sleep 0.2; done
  echo "group $g ignored SIGTERM; sending SIGKILL to that group only"
  kill -KILL -- "-$g" 2>/dev/null
  for i in $(seq 1 25); do group_alive "$g" || return 0; sleep 0.2; done
  return 1
}
# --- server-side transactions of the connected role --------------------------------------------------------
# A transaction is identified by pid/backend_start/xact_start, never by PID alone: a pooler (or any long-lived connection)
# reuses one backend for many transactions, and the OS reuses PIDs. Only the exact transactions open at baseline are ignored.
SESS_FROM="from pg_stat_activity where datname=current_database() and usename=current_user and pid<>pg_backend_pid()"
SESS_BLIND="(state is null or state='disabled' or backend_start is null)"          # state cannot be observed
SESS_BUSY="(xact_start is not null or backend_xid is not null or state in ('active','fastpath function call') or state like 'idle in transaction%')"
SESS_KEY="coalesce(pid::text||'/'||extract(epoch from backend_start)::text||'/'||extract(epoch from xact_start)::text,'?')"   # '?' is never in a baseline
valid_baseline() { local t='[0-9]+/[0-9]+(\.[0-9]+)?/[0-9]+(\.[0-9]+)?'; [[ -z $1 || $1 =~ ^$t(,$t)*$ ]]; }
session_snapshot() { # prints the baseline; fails if the query fails or any session cannot be observed
  local r
  r=$(Q -c "select case when count(*) filter (where $SESS_BLIND)>0 then 'INDETERMINATE' else coalesce(string_agg($SESS_KEY, ',' order by pid) filter (where $SESS_BUSY and xact_start is not null),'') end $SESS_FROM") || return 1
  valid_baseline "$r" || return 1
  printf '%s\n' "$r"
}
# A dead CLI does not prove the server finished: wait until no open transaction/statement outside the baseline remains.
# Without a baseline every one counts (unrelated work then stops the run conservatively; nothing is ever cancelled).
# Each probe is its own connection and statement, so the statistics snapshot is fresh.
wait_new_sessions_gone() {
  local i n base=${SESS_BASE-}
  valid_baseline "$base" || return 1
  for i in $(seq 1 "${FIN_SESSION_WAIT:-60}"); do
    n=$(Q -c "select count(*) $SESS_FROM and ($SESS_BLIND or ($SESS_BUSY and $SESS_KEY <> all(string_to_array('$base',','))))") || n=x
    [ "$n" = 0 ] && return 0
    sleep 1
  done
  return 1
}
# History, RPC existence and effective EXECUTE are read by ONE statement, so a COMMIT cannot fall between them. pg_proc is
# scanned as a table on purpose: to_regprocedure() follows the catalog snapshot, not the statement snapshot.
# PHASE18_STATE: applied (history row AND function) | absent (neither) | inconsistent (they really disagree) | uncertain (no answer)
phase18_snapshot() {
  local r h n
  PHASE18_STATE=uncertain; API_EXEC=x; RPC_EXISTS=x; HISTORY=
  r=$(Q -c "with f as (select p.oid from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='finance_store_annual_filing')
    select (select count(*) from supabase_migrations.schema_migrations where version='202611300001')::text||'|'||(select count(*) from f)::text
      ||'|'||(select count(*) from f where has_function_privilege('service_role',oid,'EXECUTE') or has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE'))::text
      ||'|'||coalesce((select string_agg(version,',' order by version) from supabase_migrations.schema_migrations),'')") || return 1
  IFS='|' read -r h n API_EXEC HISTORY <<<"$r"
  [[ $h =~ ^[0-9]+$ && $n =~ ^[0-9]+$ && $API_EXEC =~ ^[0-9]+$ ]] || { API_EXEC=x; return 1; }
  RPC_EXISTS=$(( n > 0 ))
  if [ "$h" -gt 0 ] && [ "$n" -gt 0 ]; then PHASE18_STATE=applied
  elif [ "$h" = 0 ] && [ "$n" = 0 ]; then PHASE18_STATE=absent
  else PHASE18_STATE=inconsistent; fi
}
known_history() {
  case $HISTORY in
    "202611210001,202611210002,202611230001,202611280001"|"202611210001,202611210002,202611230001,202611280001,202611300001"| \
    "202611210001,202611210002,202611230001,202611280001,202611300001,202612020001") return 0 ;;
    *) return 1 ;;
  esac
}
migration_barrier() { # table lock released AND no open transaction beyond the baseline
  BARRIER=ok
  wait_migration_lock_release || BARRIER=timeout
  wait_new_sessions_gone || BARRIER=timeout
}
# Phase 18 creates the new RPC closed inside its own transaction, so this only VERIFIES that. Any exposure is unexpected: it is
# recorded and reported, and NOTHING is written to the database unless REVOKE_APPROVED=1 (recovery with its separate approval).
# A run in which an exposure was seen is never accepted. CHECK_TS is the database time of the passed check (drain cutoff).
# Returns 0 closed, never seen open | 3 exposure seen (still open unless revoked) or unverifiable | 5 commit state uncertain
#       | 6 the cutover stage is no longer SEC_EXPECTED (stops without a further write)
verify_new_rpc_closed() {
  local rv i pass
  CHECK_TS=; PHASE18_STATE=uncertain
  migration_barrier
  for pass in 1 2 3 4; do
    phase18_snapshot || return 3
    stage_unchanged || return 6
    [ "$API_EXEC" = 0 ] && break
    [ $pass != 4 ] || return 3
    # EXECUTE comes from the catalog cache and can be newer than the history of the same statement. Approval D requires SEC to be
    # committed first, so a statement that starts after the grant was seen must also see SEC. Read again before deciding.
    phase18_snapshot || return 3
    stage_unchanged || return 6
    record_anomaly || echo "CRITICAL: the unexpected ACL could not be recorded in $MARKER. Phase 18 is NOT accepted: report this output; do not run recovery or Stage B."
    if [ "$REVOKE_APPROVED" != 1 ]; then
      [ "$API_EXEC" = 0 ] && continue
      return 3
    fi
    rv=1
    for i in 1 2 3 4 5; do
      if Q -v sec_expected="$SEC_EXPECTED" -f "$SD/gate-close-after-phase18-safe.sql" >/dev/null 2>&1; then rv=0; break; fi
      sleep 1
    done
    [ $rv = 0 ] || { phase18_snapshot; return 3; }
  done
  CHECK_TS=$(Q -c "select clock_timestamp()") || return 3
  ! anomaly_recorded || return 3
  [ "$BARRIER" = ok ] || return 5
  case $PHASE18_STATE in applied|absent) return 0 ;; *) return 5 ;; esac
}
drain_pending() { Q -v revoke_ts="'$CHECK_TS'" -f "$SD/drain-after-revoke.sql" | tail -1; }
