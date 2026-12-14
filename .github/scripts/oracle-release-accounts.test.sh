#!/usr/bin/env bash
# Release flow with real, separate accounts: owner of the code, service account and
# deployment account. It creates and removes local users and one systemd unit, so
# it only runs as root on a disposable machine such as a CI runner.
set -euo pipefail

[[ $EUID == 0 && ${ALLOW_ACCOUNT_CHANGES:-} == 1 ]] || {
  echo 'Run as root with ALLOW_ACCOUNT_CHANGES=1 on a disposable machine only.' >&2
  exit 1
}
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
accounts=(rocky finance-api finance-deploy)
for account in "${accounts[@]}"; do
  if id "$account" >/dev/null 2>&1; then
    echo "Refusing to run: the account $account already exists." >&2
    exit 1
  fi
done
unit=/run/systemd/system/finance-dashboard-api.service
[[ ! -e $unit && ! -e /etc/systemd/system/finance-dashboard-api.service ]] || {
  echo 'Refusing to run: the API unit already exists.' >&2
  exit 1
}
declare -A service_pid=()
# Not under /tmp: the isolation being tested hides it.
box=
cleanup() {
  kill "${service_pid[@]}" 2>/dev/null || true
  rm -f -- "$unit"
  systemctl daemon-reload || true
  if [[ -n $box ]]; then rm -rf -- "$box"; fi
  for account in "${accounts[@]}"; do userdel "$account" >/dev/null 2>&1 || true; done
}
trap cleanup EXIT
for account in "${accounts[@]}"; do
  useradd --system --user-group --no-create-home --shell /usr/sbin/nologin "$account"
done
umask 022
box=$(mktemp -d /srv/api-account-test.XXXXXXXX)
chmod 0755 "$box"
export TEST_SANDBOX="$box"

mkdir -p "$box/bin" "$box/live/node_modules/old" "$box/dropins" "$box/next"
echo 'previous runtime' > "$box/live/server.mjs"
echo 'previous dependency' > "$box/live/node_modules/old/index.js"
chmod -R go= "$box/live/node_modules"
chown -R rocky:rocky "$box/live"

echo 'next runtime' > "$box/next/server.mjs"
echo 'export {}' > "$box/next/fixture-provider.mjs"
echo 'export {}' > "$box/next/market-cache.mjs"
echo '{}' > "$box/next/package.json"
echo '{}' > "$box/next/package-lock.json"
tar -cf "$box/incoming.tar" -C "$box/next" .

cat > "$box/bin/systemctl" <<'SH'
#!/usr/bin/env bash
case "$*" in
  'show -p User --value '*) cat "$TEST_SANDBOX/unit-user" ;;
  'show -p ProtectSystem --value '*) echo strict ;;
  'show -p DynamicUser --value '*) echo no ;;
  'show -p NeedDaemonReload --value '*) echo no ;;
  'show -p ReadWritePaths --value '*) echo "$TEST_SANDBOX/state/financials" ;;
  'show -p MainPID --value '*) cat "$TEST_SANDBOX/pid" ;;
  'show -p InvocationID --value '*) printf '%032d\n' 1 ;;
  show*) ;;
  is-active*) exit 0 ;;
  start*)
    printf '%s\0' "DART_FINANCIAL_CACHE_DIR=$TEST_SANDBOX/state/financials" DART_FINANCIAL_CACHE_VERIFY=1 \
      > "$TEST_SANDBOX/service-environ" ;;
esac
SH
# The deployment account installs with the receiver's umask 077.
cat > "$box/bin/npm" <<'SH'
#!/usr/bin/env bash
# The deployment account must not be able to move its incoming directory.
chmod 0777 .
if mv -- "$PWD" "$PWD.moved" 2>/dev/null; then exit 1; fi
mkdir -p node_modules/fixture
echo dependency > node_modules/fixture/index.js
SH
printf '#!/usr/bin/env bash\necho 200\n' > "$box/bin/curl"
printf '#!/usr/bin/env bash\necho rw\n' > "$box/bin/findmnt"
printf '#!/usr/bin/env bash\nshift 4\nexec "$@"\n' > "$box/bin/nsenter"
printf '#!/usr/bin/env bash\nexit 0\n' > "$box/bin/restorecon"
chmod 0755 "$box/bin/"*
: > "$box/service-environ"

sed -e "s|^api=.*|api=$box/live|" \
  -e "s|^dart_parent=.*|dart_parent=$box/state|" \
  -e "s|^dart_dropin_dir=.*|dart_dropin_dir=$box/dropins|" \
  -e "s|/proc/\\\$pid/environ|$box/service-environ|g" \
  "$repo/.github/scripts/oracle-release.sh" > "$box/receiver"

release() {
  { echo "$1"; cat "$box/incoming.tar"; } | PATH="$box/bin:$PATH" bash "$box/receiver"
}
as() { runuser -u "$1" -- "${@:2}"; }
expect() { "$@" || { echo "Expected to succeed: $*" >&2; exit 1; }; }
refuse() { if "$@" 2> "$box/refused.log"; then echo "Expected to fail: $*" >&2; exit 1; fi; }
cache=$box/state/financials

# A real process per account stands in for the running service.
for account in rocky finance-api; do
  setpriv --reuid="$(id -u "$account")" --regid="$(id -g "$account")" --clear-groups sleep 600 &
  service_pid[$account]=$!
done
run_service() { echo "${service_pid[$1]}" > "$box/pid"; }

# 1. The legacy account keeps the ownership it has today.
echo rocky > "$box/unit-user"
run_service rocky
release deploy-dart-cache-v1
[[ $(stat -c %U "$box/live") == rocky && $(stat -c %U "$box/live/server.mjs") == rocky ]]
[[ $(stat -c '%U:%a' "$cache") == rocky:700 ]]
expect as rocky test -r "$box/live/node_modules/fixture/index.js"

# 2. Switching the unit before the ownership change is refused.
echo finance-api > "$box/unit-user"
refuse release validate-dart-cache-v1
grep -Fq 'Restart it first' "$box/refused.log"
run_service finance-api
refuse release validate-dart-cache-v1
grep -Fq 'not owned or writable' "$box/refused.log"

# 3. The dedicated account reads the code, writes its state and nothing else.
chown -hR root:root "$box/live"
chown -R finance-api:finance-api "$cache"
release validate-dart-cache-v1
release redeploy-dart-cache-v1
[[ -z $(find "$box/live" ! -type l \( ! -user root -o -perm /022 \) -print -quit) ]]
for file in server.mjs node_modules/fixture/index.js; do
  expect as finance-api test -r "$box/live/$file"
  refuse as finance-api test -w "$box/live/$file"
done
refuse as finance-api touch "$box/live/new-file"
expect as finance-api touch "$cache/from-service"
refuse as rocky touch "$cache/from-legacy"
refuse as finance-deploy test -r "$cache"

# 4. The maintenance helper runs for real under systemd with the unit's account.
# Readable by file permissions, so only the unit's sandbox can keep it away.
echo hidden > "$box/hidden"
chown root:finance-api "$box/hidden"
chmod 0640 "$box/hidden"
expect as finance-api test -r "$box/hidden"
cat > "$unit" <<UNIT
[Service]
User=finance-api
Group=finance-api
WorkingDirectory=$box/live
Environment=DART_FINANCIAL_CACHE_DIR=$cache
ReadWritePaths=$cache
InaccessiblePaths=-$box/hidden
ExecStart=/bin/true
UNIT
systemctl daemon-reload
helper=$repo/ops/api-account/run-as-api.sh
output=$(bash "$helper" bash -c '
  id -un; id -u
  test -r server.mjs && echo code-readable
  test -w server.mjs || echo code-read-only
  touch "$DART_FINANCIAL_CACHE_DIR/from-helper" && echo state-writable
  test -z "$(ls -A /home)" && echo home-hidden
  sudo -n true 2>/dev/null || echo no-sudo
  test -r "$0" || echo unit-hidden-path' "$box/hidden")
expected=$(printf 'finance-api\n%s\ncode-readable\ncode-read-only\nstate-writable\nhome-hidden\nno-sudo\nunit-hidden-path' "$(id -u finance-api)")
[[ $output == "$expected" ]] || { printf 'Unexpected helper output:\n%s\n' "$output" >&2; exit 1; }
[[ $(stat -c %U "$cache/from-helper") == finance-api ]]
echo 'console.log(process.argv.slice(2).join(" "))' > "$box/probe.mjs"
[[ $(bash "$helper" --script "$box/probe.mjs" one two) == 'one two' ]]
refuse bash "$helper" false

# Environment files through a real systemd unit, for both accounts.
echo 'FROM_REQUIRED=required SHARED=required' | tr ' ' '\n' > "$box/required.env"
echo 'FROM_OPTIONAL=optional SHARED=optional' | tr ' ' '\n' > "$box/optional.env"
write_unit() {
  {
    printf '[Service]\nUser=%s\nGroup=%s\nWorkingDirectory=%s\n' "$1" "$1" "$box/live"
    printf 'Environment=SHARED=inline\nInaccessiblePaths=-%s\nExecStart=/bin/true\n' "$box/hidden"
    printf 'EnvironmentFile=%s\n' "${@:2}"
  } > "$unit"
  systemctl daemon-reload
}
values() {
  bash "$helper" bash -c 'echo "$(id -un) ${FROM_REQUIRED:-none} ${FROM_OPTIONAL:-none} $SHARED"
    test ! -r "$0" || echo hidden-path-readable' "$box/hidden"
}
check() {
  local output
  output=$(values) || { echo "Helper failed, expected: $1" >&2; exit 1; }
  [[ $output == "$1" ]] || { printf 'Expected "%s", got "%s"\n' "$1" "$output" >&2; exit 1; }
}
for account in rocky finance-api; do
  chown "root:$account" "$box/hidden"
  # Present optional file; the later file wins over the earlier one and Environment=.
  write_unit "$account" "$box/required.env" "-$box/optional.env"
  check "$account required optional optional"
  write_unit "$account" "-$box/optional.env" "$box/required.env"
  check "$account required optional required"
  # Missing optional file.
  write_unit "$account" "$box/required.env" "-$box/absent.env"
  check "$account required none required"
  # Missing required file: the command must not run.
  write_unit "$account" "$box/absent.env" "-$box/optional.env"
  refuse bash "$helper" bash -c 'echo ran > /dev/stdout; exit 0'
done

# 5. Rolling back to the legacy account needs no change to the code tree.
rm -f -- "$cache/from-service" "$cache/from-helper"
chown -R rocky:rocky "$cache"
echo rocky > "$box/unit-user"
run_service rocky
release validate-dart-cache-v1
release redeploy-dart-cache-v1
[[ $(stat -c %U "$box/live/server.mjs") == root ]]
expect as rocky test -r "$box/live/node_modules/fixture/index.js"
echo 'Oracle release with separate accounts passed'
