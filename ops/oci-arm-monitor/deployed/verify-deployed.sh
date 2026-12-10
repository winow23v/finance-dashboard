#!/bin/bash
# Compare git copies with the running files on AMD (read-only). Usage: ./verify-deployed.sh [ssh-host=oracle]
set -uo pipefail; host=${1:-oracle}; here=$(cd "$(dirname "$0")" && pwd); bad=0
while read -r sum name; do
  remote=$(ssh -n -o BatchMode=yes -o ConnectTimeout=10 "$host" "sha256sum /home/rocky/oci-arm-monitor/$name" 2>/dev/null | cut -d' ' -f1)
  [ "$remote" = "$sum" ] && echo "same  $name" || { echo "DIFF  $name"; bad=1; }
done < "$here/SHA256SUMS"; exit $bad
