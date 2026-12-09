#!/bin/bash
# Backs up /var/lib/apprun/apps/*/data (programs stop being written by hand: they must keep state only there). Keeps 7 archives per program,
# skips if the backup area would use more than 40 % of the disk. Restore: stop the program, `tar -C / -xzf <archive>`, start it.
set -euo pipefail
base=/var/lib/apprun/apps; dest=/var/lib/apprun/backups; install -d -o apprun -g apprun -m 0750 "$dest"
used=$(df --output=pcent /var/lib/apprun | tail -1 | tr -dc 0-9)
[ "$used" -lt 80 ] || { echo "disk ${used}% used: backup skipped" >&2; exit 1; }
for dir in "$base"/*/data; do
  [ -d "$dir" ] || continue
  name=$(basename "$(dirname "$dir")")
  runuser -u apprun -- tar -C / -czf "$dest/$name-$(date -u +%Y%m%dT%H%M%SZ).tar.gz" "${dir#/}"
  ls -1t "$dest/$name"-*.tar.gz | tail -n +8 | xargs -r rm -f
done
