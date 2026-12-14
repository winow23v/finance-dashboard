#!/usr/bin/env bash
# Checks the options the helper builds. No unit or account is touched.
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
box=$(mktemp -d)
trap 'rm -rf -- "$box"' EXIT
mkdir "$box/bin"
export BOX="$box"
cat > "$box/bin/systemctl" <<'SH'
#!/usr/bin/env bash
case "$3" in
  User) cat "$BOX/user" ;;
  WorkingDirectory) echo /srv/api ;;
  SupplementaryGroups) echo shared-readers ;;
  UMask) echo 0027 ;;
  UnsetEnvironment) cat "$BOX/unset" 2>/dev/null || true ;;
  ReadWritePaths) echo '/srv/state/a /srv/state/b' ;;
  ReadOnlyPaths) echo /srv/status ;;
  InaccessiblePaths) echo '-/srv/secret/a -/srv/secret/b' ;;
  Environment) cat "$BOX/environment" ;;
  EnvironmentFiles) cat "$BOX/environment-files" ;;
esac
SH
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$@" > "$BOX/arguments"\n' > "$box/bin/systemd-run"
chmod +x "$box/bin/"*
sed -e 's|^\[\[ $EUID == 0 \]\].*|:|' -e "s|^service_users=.*|service_users=$(id -un)|" \
  -e "s|^script_parent=.*|script_parent=$box|" "$here/run-as-api.sh" > "$box/helper"
run() { PATH="$box/bin:$PATH" bash "$box/helper" "$@"; }
id -un > "$box/user"
echo 'A=1 B=two' > "$box/environment"
printf '/etc/app/one.env (ignore_errors=no)\n/etc/app/two.env (ignore_errors=yes)\n/etc/app/three.env (ignore_errors=no)\n' \
  > "$box/environment-files"

run node tool.mjs '--max=1'
for expected in "User=$(id -un)" WorkingDirectory=/srv/api ProtectHome=tmpfs PrivateUsers=true NoNewPrivileges=true \
  ProtectSystem=strict SupplementaryGroups=shared-readers 'ReadWritePaths=/srv/state/a /srv/state/b' \
  UMask=0027 ReadOnlyPaths=/srv/status 'InaccessiblePaths=-/srv/secret/a -/srv/secret/b' \
  Environment=A=1 Environment=B=two; do
  grep -Fxq -- "$expected" "$box/arguments" || { echo "Missing option: $expected" >&2; exit 1; }
done
[[ $(sed -n '/^--$/,$p' "$box/arguments" | tr '\n' ' ') == '-- node tool.mjs --max=1 ' ]]
# Optional files keep their prefix, required files do not get one, and the order stays.
[[ $(grep '^EnvironmentFile=' "$box/arguments" | tr '\n' ' ') == \
  'EnvironmentFile=/etc/app/one.env EnvironmentFile=-/etc/app/two.env EnvironmentFile=/etc/app/three.env ' ]]

echo 'console.log(1)' > "$box/tool.mjs"
run --script "$box/tool.mjs" one
grep -q '/finance-api-script\..*/tool\.mjs$' "$box/arguments"
[[ -z $(find "$box" -maxdepth 1 -name 'finance-api-script.*') ]]

refused() { rm -f "$box/arguments"; if run "$@" 2>/dev/null; then echo "Accepted: $*" >&2; exit 1; fi; [[ ! -e $box/arguments ]]; }
refused
refused --script "$box/missing.mjs"
echo 'A="x y"' > "$box/environment"
refused true
echo 'A=1' > "$box/environment"
for entry in '/etc/app/one.env' '/etc/app/one.env (ignore_errors=maybe)' 'etc/app/one.env (ignore_errors=no)' \
  '/etc/app/*.env (ignore_errors=yes)' '/etc/app/a b.env (ignore_errors=no)'; do
  echo "$entry" > "$box/environment-files"
  refused true
done
: > "$box/environment-files"
run true
echo SOME_TOKEN > "$box/unset"
refused true
rm "$box/unset"
for user in '' root someone-else; do
  echo "$user" > "$box/user"
  refused true
done
echo 'API account helper checks passed'
