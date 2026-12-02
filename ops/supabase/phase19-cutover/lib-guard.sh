# Sourced by the cutover scripts (never executed directly). Requires SD = this directory.
# Guards: file integrity, target shape (no password in URL, TLS), explicit target confirmation, pinned migrations.
PINS='17c0b2341175e5dd9adbaf7462646d75f5e4fe7ee08f3d064d4245d8aa6b194e  202611210001_finance_members.sql
ed54351f8f04a6df33040c95bec9030337c3c7049e6106334cf29ab49f1c78c8  202611210002_finance_member_service_grants.sql
7676f4e04b5bdfb44673f86cdbba771b748092c1529657b7ff159410f3d27a0c  202611230001_finance_member_watchlist.sql
4eb4abc4fa2e82457e317655691346b05513c06088ec185b7e4e59bf39eb0f80  202611280001_finance_storage.sql
5bc6b42376ac7d0e0675567792cf025d3b7bed5d5f622570dbd7372c9a52317b  202611300001_finance_filing_only.sql
09d41caa5ea3907c25d991880277f6101983dfcd3f804c952f303711c36b5c96  202612020001_finance_security_boundary.sql'

parse_args() {
  APPLY=0; CONFIRM=; P18=0; PREIMAGE=
  while [ $# -gt 0 ]; do
    case $1 in
      --apply) APPLY=1 ;;
      --confirm-target) CONFIRM=${2:-}; shift ;;
      --p18-verified) P18=1 ;;
      --preimage) PREIMAGE=${2:-}; shift ;;
      *) echo "ABORT: unknown argument $1"; exit 2 ;;
    esac; shift
  done
  # Approval flags are command-line only. Environment values are ignored on purpose.
}

fin_guard() {
  [ -n "${FIN_URL:-}" ] || { echo "ABORT: FIN_URL is not set"; exit 2; }
  (cd "$SD" && sha256sum -c CUTOVER-SHA256SUMS --quiet) >/dev/null 2>&1 \
    || { echo "ABORT: cutover files differ from CUTOVER-SHA256SUMS"; exit 2; }
  TARGET=$(python3 -I -c '
import sys, urllib.parse as u
p = u.urlsplit(sys.argv[1]); q = u.parse_qs(p.query)
if p.scheme not in ("postgresql", "postgres") or p.password is not None or not p.username or not p.path.strip("/"):
    sys.exit(3)
host = (q.get("host", [""])[0] or p.hostname or "")
if not host.startswith("/") and q.get("sslmode", [""])[0] not in ("require", "verify-ca", "verify-full"):
    sys.exit(4)
print("%s@%s:%s/%s" % (p.username, host, p.port or 5432, p.path.strip("/")))
' "$FIN_URL") || { echo "ABORT: FIN_URL must be postgresql://user@host:port/db with sslmode=require and NO password"; exit 2; }
  echo "TARGET=$TARGET"
}

fin_confirm() {
  [ "$APPLY" = 1 ] || return 0
  [ "$CONFIRM" = "$TARGET" ] || { echo "ABORT: --apply needs --confirm-target equal to the TARGET printed above"; exit 2; }
}

check_wd() { # dir, number of pinned migrations that must be present (and nothing else)
  local dir=$1 n=$2 want have
  want=$(printf '%s\n' "$PINS" | head -n "$n" | awk '{print $2}')
  have=$(ls "$dir/supabase/migrations" 2>/dev/null)
  [ "$want" = "$have" ] || { echo "ABORT: $dir must contain exactly the first $n pinned migrations"; exit 2; }
  printf '%s\n' "$PINS" | head -n "$n" | (cd "$dir/supabase/migrations" && sha256sum -c --quiet) >/dev/null 2>&1 \
    || { echo "ABORT: migration checksum mismatch in $dir"; exit 2; }
}
