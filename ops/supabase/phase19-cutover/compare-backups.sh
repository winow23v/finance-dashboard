#!/usr/bin/env bash
# Read-only comparison of two verified backup directories. Usage: compare-backups.sh <old> <new>
set -uo pipefail; old=$1; new=$2
for d in "$old" "$new"; do (cd "$d" && sha256sum -c SHA256SUMS | grep -vc ': OK' | sed "s#^#checksum_failures($d)=#"); done
echo "--- byte-identical evidence files"
for f in source-inventory.json source-roles.json source-extensions.json source-metadata.json inventory.sql backup-data-manifest.sql roles-after.json; do
  cmp -s "$old/$f" "$new/$f" && echo "IDENTICAL $f" || echo "DIFFERENT $f"; done
norm() { grep -vE '^\\(un)?restrict ' "$1"; }
for f in schema-source.sql roles.sql; do
  n=$(diff <(norm "$old/$f") <(norm "$new/$f") | grep -c '^[<>]'); echo "$f meaningful_diff_lines=$n"; done
t=$(mktemp -d); sed 1,20d "$old/archive.contents" | sed -E 's/^[0-9]+; [0-9]+ [0-9]+ //' | sort > $t/a; sed 1,20d "$new/archive.contents" | sed -E 's/^[0-9]+; [0-9]+ [0-9]+ //' | sort > $t/b
cmp -s $t/a $t/b && echo "archive TOC (normalized) IDENTICAL" || echo "archive TOC DIFFERENT"; rm -rf $t
echo "--- table fingerprints that differ (name|rows)"
diff "$old/source-data.txt" "$new/source-data.txt" | grep '^[<>]' | cut -d'|' -f1,2
