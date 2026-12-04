#!/usr/bin/env bash
# Offline check that the migration files of a COMMIT are exactly the verified ones (the PINS of lib-guard.sh). Reads git only.
# Usage: check-apply-files.sh [commit]   (default HEAD). Run it on the approved merge commit before building any work directory.
# Exit: 0 identical | 1 a file differs, is missing, or another migration up to the last pinned version exists | 2 cannot read
set -uo pipefail
SD=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd); . "$SD/lib-guard.sh"
rev=$(git -C "$SD" rev-parse --verify "${1:-HEAD}^{commit}" 2>/dev/null) || { echo "ABORT: unknown commit"; exit 2; }
last=$(printf '%s\n' "$PINS" | tail -1 | awk '{print $2}'); bad=0
echo "commit=$rev"
while read -r want name; do
  if have=$(git -C "$SD" show "$rev:supabase/migrations/$name" 2>/dev/null | sha256sum) && [ "${have%% *}" = "$want" ]; then echo "OK       $want  $name"
  else echo "MISMATCH ${have%% *}  $name (verified: $want)"; bad=1; fi
done <<<"$PINS"
names=$(git -C "$SD" ls-tree --name-only --full-tree "$rev" supabase/migrations/ | sed 's#.*/##') || exit 2
for n in $names; do
  [[ $n > $last ]] && continue
  printf '%s\n' "$PINS" | awk '{print $2}' | grep -qx -- "$n" || { echo "UNEXPECTED $n"; bad=1; }
done
[ $bad = 0 ] && echo "result=IDENTICAL" || echo "result=DIFFERENT - do not apply from this commit"
exit $bad
