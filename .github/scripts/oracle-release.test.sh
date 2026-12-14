#!/usr/bin/env bash
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
workflow="$repo/.github/workflows/oracle-vps.yml"
script="$repo/.github/scripts/oracle-release.sh"
bash -n "$script"
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT

required=(
  server.mjs market-cache.mjs krx-backfill.mjs oci-monitor-status-provider.mjs oci-monitor-web-provider.mjs package.json package-lock.json
  issuer-market-coverage-provider.mjs membership-provider.mjs market-index-provider.mjs krx-provider.mjs krx-calendar-provider.mjs us-market-provider.mjs
  fred-provider.mjs ecos-provider.mjs dart-provider.mjs fx-provider.mjs public-provider.mjs
)

# Check the production sender's pathspec against a disposable repository
# containing the retired file, even after that file has been deleted from main.
selection=$(sed -n '/^[[:space:]]*release_files=($/,/^[[:space:]]*)$/p' "$workflow")
[[ -n $selection ]]
mkdir -p "$fixture/sender/vps-api"
git init -q "$fixture/sender"
ship_tests=(krx-provider.test.mjs)
excluded=(sec-provider.mjs krx-backfill-extra.mjs api.env .env)
for file in "${required[@]}" "${ship_tests[@]}" "${excluded[@]}"; do
  touch "$fixture/sender/vps-api/$file"
done
for file in krx-backfill.mjs krx-provider.mjs krx-calendar-provider.mjs public-provider.mjs oci-monitor-status-provider.mjs oci-monitor-web-provider.mjs; do
  cp -- "$repo/vps-api/$file" "$fixture/sender/vps-api/$file"
done
mkdir "$fixture/sender/vps-api/.krx-cache"
touch "$fixture/sender/vps-api/.krx-cache/krx-request-budget.json"
git -C "$fixture/sender" add -- vps-api
work="$fixture/staged"
mkdir "$work"
(
  cd "$fixture/sender"
  bash -euo pipefail -c "$selection"$'\n''git ls-files -z -- "${release_files[@]}" |
    tar --null --transform="s|^vps-api/||" -cf "$1" -T -' bash "$fixture/api.tar"
)
diff -u <(printf '%s\n' "${required[@]}" "${ship_tests[@]}" | sort) <(tar -tf "$fixture/api.tar" | sort)
tar -xf "$fixture/api.tar" -C "$work"

# Run the workflow's sender with a fake ssh: the server address comes only from
# a repository secret (so run logs mask it), and a missing or unsafe value stops before ssh.
sender=$(awk '
  /^      - name: Send tracked API release to Oracle$/ { found=1 }
  found && /^        run: \|$/ { body=1; next }
  body && /^      - / { exit }
  body { sub(/^          /, ""); print }
' "$workflow")
[[ -n $sender ]]
mkdir "$fixture/sender-bin"
printf '#!/usr/bin/env bash\ncat >/dev/null\nprintf "%%s\\n" "$@" > "$SSH_ARGS"\n' > "$fixture/sender-bin/ssh"
chmod +x "$fixture/sender-bin/ssh"
send() {
  rm -f -- "$fixture/ssh-args"
  (cd "$repo" && env PATH="$fixture/sender-bin:$PATH" SSH_ARGS="$fixture/ssh-args" RELEASE_MODE=validate \
    ORACLE_SSH_PRIVATE_KEY=fixture ORACLE_SSH_KNOWN_HOSTS=fixture ORACLE_SSH_HOST="$1" bash -c "$sender") 2>/dev/null
}
for host in '' '-oProxyCommand=id' 'a b' 'user@host' 'host;id' 'host.'; do
  if send "$host" || [[ -e $fixture/ssh-args ]]; then
    echo "Sender accepted an unsafe server address: $host" >&2
    exit 1
  fi
done
send release.example.test
grep -Fxq 'finance-deploy@release.example.test' "$fixture/ssh-args"
grep -Fxq 'StrictHostKeyChecking=yes' "$fixture/ssh-args"
grep -Fq 'ORACLE_SSH_HOST: ${{ secrets.ORACLE_SSH_HOST }}' "$workflow"
if grep -q 'vars\.ORACLE_SSH' "$workflow"; then
  echo 'The server address must not come from a variable: run logs would show it' >&2
  exit 1
fi
if grep -Eq 'finance-deploy@[0-9]' "$workflow"; then
  echo 'The workflow hardcodes the server address' >&2
  exit 1
fi

# Run the receiver's actual filename rules against permitted and retired files.
rules=$(sed -n '/^[[:space:]]*case "\$entry" in$/,/^[[:space:]]*esac$/p' "$script")
[[ -n $rules ]]
for file in "${required[@]}" "${ship_tests[@]}"; do
  bash -euc 'entry=$1'$'\n'"$rules" bash "$file"
done
for file in "${excluded[@]}" .krx-cache; do
  if bash -euc 'entry=$1'$'\n'"$rules" bash "$file"; then
    echo "Oracle receiver accepted excluded entry: $file" >&2
    exit 1
  fi
done

# Execute only the candidate-copy section. No service commands are executed.
copy_candidate=$(awk '
  /^cp -a -- "\$api" "\$release\/api"$/ { copying=1 }
  /^rm -rf -- "\$release\/api\/node_modules"$/ { copying=0; bounded=1; exit }
  copying { print }
  END { if (!bounded) exit 1 }
' "$script")
[[ -n $copy_candidate ]]
api="$fixture/live"
release="$fixture/release"
backup="$fixture/backup"
mkdir -p "$api/.krx-cache/member" "$release" "$backup"
printf 'old runtime\n' > "$api/sec-provider.mjs"
printf 'untouched rollback\n' > "$backup/sec-provider.mjs"
printf 'local settings fixture\n' > "$api/api.env"
printf 'existing OHLCV fixture\n' > "$api/.krx-cache/member/ohlcv-KOSPI-2026-11-20.json"
chmod 0600 "$api/api.env" "$api/.krx-cache/member/ohlcv-KOSPI-2026-11-20.json"
api="$api" release="$release" bash -euc "$copy_candidate"
[[ ! -e $release/api/sec-provider.mjs && ! -L $release/api/sec-provider.mjs ]]
grep -Fxq 'old runtime' "$api/sec-provider.mjs"
grep -Fxq 'untouched rollback' "$backup/sec-provider.mjs"
cmp -s "$api/api.env" "$release/api/api.env"
install_candidate=$(awk '
  /^runtime_files=\(/ { copying=1 }
  copying { print }
  copying && /^done$/ { bounded=1; exit }
  END { if (!bounded) exit 1 }
' "$script")

# Older archives still stage without a CLI. The new archive installs it
# without running it or changing the live tree or its rollback backup.
mv -- "$work/krx-backfill.mjs" "$fixture/krx-backfill.mjs"
api="$api" release="$release" work="$work" bash -euc "$install_candidate"
[[ ! -e $release/api/krx-backfill.mjs ]]
mv -- "$fixture/krx-backfill.mjs" "$work/krx-backfill.mjs"
api="$api" release="$release" work="$work" bash -euc "$install_candidate"
cmp -s "$repo/vps-api/oci-monitor-status-provider.mjs" "$release/api/oci-monitor-status-provider.mjs"
cmp -s "$repo/vps-api/oci-monitor-web-provider.mjs" "$release/api/oci-monitor-web-provider.mjs"
cli="$release/api/krx-backfill.mjs"
cmp -s "$work/krx-backfill.mjs" "$cli"
[[ $(stat -c '%a:%u:%g' "$cli") == "644:$(stat -c '%u:%g' "$api")" ]]
[[ ! -e $release/api/krx-provider.test.mjs && ! -e $api/krx-backfill.mjs ]]
printf 'previous CLI\n' > "$api/krx-backfill.mjs"
cp -p -- "$api/krx-backfill.mjs" "$backup/krx-backfill.mjs"
install -m 0640 -- "$api/krx-backfill.mjs" "$cli"
api="$api" release="$release" work="$work" bash -euc "$install_candidate"
cmp -s "$work/krx-backfill.mjs" "$cli"
[[ $(stat -c '%a:%u:%g' "$cli") == "644:$(stat -c '%u:%g' "$api/krx-backfill.mjs")" ]]
cmp -s "$api/krx-backfill.mjs" "$backup/krx-backfill.mjs"
for local_file in api.env .krx-cache/member/ohlcv-KOSPI-2026-11-20.json; do
  cmp -s "$api/$local_file" "$release/api/$local_file"
  [[ $(stat -c '%a:%u:%g' "$api/$local_file") == "$(stat -c '%a:%u:%g' "$release/api/$local_file")" ]]
done

# Run the installed CLI on a disposable member cache. It sees the collector's
# rolling ledger and cannot dispatch while the collection lock is held.
cache="$fixture/member-cache"
mkdir "$cache"
cat > "$fixture/no-upstream.mjs" <<'EOF'
Date.now = () => Date.parse('2026-11-25T01:10:00Z')
globalThis.fetch = () => { throw new Error('Unexpected upstream call in release fixture') }
EOF
printf '%s\n' '{"requests":[1795568940000],"blockedUntil":0,"lastDispatch":0}' > "$cache/krx-request-budget.json"
export KRX_MEMBER_CACHE_DIR="$cache" KRX_CALENDAR_OVERRIDES='' KRX_API_KEY=fixture
plan=$(node --import "$fixture/no-upstream.mjs" "$cli" --member --plan 2026-11-23)
node -e '
  const plan = JSON.parse(process.argv[1])
  if (plan.root !== process.env.KRX_MEMBER_CACHE_DIR || plan.attempts !== 0 ||
      plan.maxRequests !== 4 || plan.remainingRequests !== 299) process.exit(1)
' "$plan"
# The ETP command is a plan unless explicitly applied, even with automatic
# collection enabled. Validate the installed file with the same shared budget.
etp_plan=$(KRX_ETP_BACKFILL=1 node --import "$fixture/no-upstream.mjs" "$cli" --member --etp)
limited_plan=$(node --import "$fixture/no-upstream.mjs" "$cli" --member --etp --plan --max=1 --sessions=500)
node -e '
  const [plan, limited] = process.argv.slice(1).map(text => JSON.parse(text))
  if (!plan.dryRun || plan.requested || plan.targetSessions !== 400 || plan.allowance !== 100 ||
      plan.sharedRemaining !== 299 || plan.reserve !== 60 || !limited.dryRun ||
      limited.targetSessions !== 500 || limited.allowance !== 1) process.exit(1)
' "$etp_plan" "$limited_plan"
for flags in '--apply --plan' '--max=101' '--sessions=0' '--sessions=501' '--max=1,2' '--max=1 --max=2' '--sessions=0x10' '2026-12-10'; do
  read -ra options <<< "$flags"
  if node --import "$fixture/no-upstream.mjs" "$cli" --member --etp "${options[@]}" > "$fixture/etp-out" 2> "$fixture/etp-err"; then
    echo "ETP CLI accepted invalid arguments $flags" >&2
    exit 1
  fi
  grep -Eq 'KRX_INVALID_RECOVERY_PLAN|Usage: krx-backfill.mjs --etp' "$fixture/etp-err"
done
[[ ! -e $cache/backfill.flock && ! -e $cache/etp-backfill.json ]]
if flock "$cache/backfill.flock" node --import "$fixture/no-upstream.mjs" "$cli" \
  --member --etp --apply > "$fixture/busy-out" 2> "$fixture/busy-err"; then
  echo 'ETP CLI ignored the collector lock' >&2
  exit 1
fi
grep -Fq '"stopped":"KRX_BACKFILL_BUSY"' "$fixture/busy-err"
if flock "$cache/backfill.flock" node --import "$fixture/no-upstream.mjs" "$cli" \
  --member --apply 2026-11-23 > "$fixture/busy-out" 2> "$fixture/busy-err"; then
  echo 'Oracle-installed CLI ignored the collector lock' >&2
  exit 1
fi
grep -Fq '"stopped":"KRX_BACKFILL_BUSY"' "$fixture/busy-err"
[[ ! -e $cache/krx-missing-recovery.json ]]
echo 'Oracle packaging, CLI installation and shared cache controls passed'

# Run the receiver against an isolated filesystem and fake systemd. Keep its
# actual cache preparation, validation, runtime swap and EXIT rollback logic.
cp -- "$repo/vps-api/market-cache.mjs" "$work/market-cache.mjs"
cp -- "$repo/vps-api/server.mjs" "$work/server.mjs"

# legacy: the account that owns its own code. isolated: an account that must not.
# One unprivileged account plays both; .github/scripts/oracle-release-accounts.test.sh
# separates the owner and the service account for real.
for slot in legacy isolated; do
sandbox="$fixture/dart-release-$slot"
if [[ $slot == legacy ]]; then slot_legacy_user=$(id -un); else slot_legacy_user=not-$(id -un); fi
mkdir -p "$sandbox/bin" "$sandbox/live/node_modules" "$sandbox/dropins"
cp -- "$repo/vps-api/server.mjs" "$sandbox/live/server.mjs"
tar -cf "$sandbox/incoming.tar" -C "$work" .
cat > "$sandbox/bin/systemctl" <<'SH'
#!/usr/bin/env bash
case "$*" in
  'show -p User --value finance-dashboard-api.service')
    if [[ -f $TEST_SANDBOX/unit-user ]]; then cat "$TEST_SANDBOX/unit-user"; else id -un; fi ;;
  'show -p Group --value finance-dashboard-api.service')
    if [[ -f $TEST_SANDBOX/unit-group ]]; then cat "$TEST_SANDBOX/unit-group"; else id -gn; fi ;;
  'show -p ProtectSystem --value finance-dashboard-api.service') echo strict ;;
  'show -p DynamicUser --value finance-dashboard-api.service')
    if [[ -f $TEST_SANDBOX/dynamic-user ]]; then echo yes; else echo no; fi ;;
  'show -p NeedDaemonReload --value finance-dashboard-api.service')
    if [[ -f $TEST_SANDBOX/pending-unit ]]; then echo yes; else echo no; fi ;;
  'show -p Environment --value finance-dashboard-api.service')
    if [[ -f $TEST_SANDBOX/inline-environment ]]; then cat "$TEST_SANDBOX/inline-environment"; fi ;;
  'show -p PassEnvironment -p UnsetEnvironment --value finance-dashboard-api.service') ;;
  show-environment)
    if [[ -f $TEST_SANDBOX/manager-environment ]]; then cat "$TEST_SANDBOX/manager-environment"; fi ;;
  'show -p EnvironmentFiles --value finance-dashboard-api.service')
    printf '%s (ignore_errors=no)\n' "$TEST_SANDBOX/api.env" ;;
  'show -p ReadWritePaths --value finance-dashboard-api.service')
    printf '%s' '/var/lib/finance-krx /var/lib/finance-us-market'
    if [[ -f $TEST_SANDBOX/loaded-dropin ]]; then
      printf ' %s' "$TEST_SANDBOX/state/financials"
    fi
    printf '\n' ;;
  'show -p MainPID --value finance-dashboard-api.service') echo 1 ;;
  'show -p InvocationID --value finance-dashboard-api.service')
    printf '%032d\n' "$(cat "$TEST_SANDBOX/invocation")" ;;
  is-active*) exit 0 ;;
  *)
    printf '%s\n' "$1" >> "$TEST_SANDBOX/service-actions"
    if [[ $1 == daemon-reload ]]; then
      if [[ -f $TEST_SANDBOX/dropins/90-dart-financial-cache.conf ]]; then
        touch "$TEST_SANDBOX/loaded-dropin"
      else
        rm -f "$TEST_SANDBOX/loaded-dropin"
      fi
    fi
    if [[ $1 == start || $1 == restart ]]; then
      wc -l < "$TEST_SANDBOX/service-actions" > "$TEST_SANDBOX/invocation"
      : > "$TEST_SANDBOX/service-environ"
      if [[ -f $TEST_SANDBOX/loaded-dropin ]]; then
        printf '%s\0' "DART_FINANCIAL_CACHE_DIR=$TEST_SANDBOX/state/financials" DART_FINANCIAL_CACHE_VERIFY=1 \
          > "$TEST_SANDBOX/service-environ"
      fi
    fi
    if [[ $1 == start && -n ${FAIL_DART_CONFIGURATION:-} ]]; then
      touch "$TEST_SANDBOX/fail-mount"
    elif [[ $1 == restart ]]; then
      rm -f "$TEST_SANDBOX/fail-mount"
    fi ;;
esac
SH
cat > "$sandbox/bin/runuser" <<'SH'
#!/usr/bin/env bash
shift 3
exec "$@"
SH
cat > "$sandbox/bin/ps" <<'SH'
#!/usr/bin/env bash
if [[ -f $TEST_SANDBOX/stale-process ]]; then echo 0; else id -u; fi
SH
cat > "$sandbox/bin/npm" <<'SH'
#!/usr/bin/env bash
[[ -z ${FAIL_STAGE:-} ]] || exit 1
mkdir -p node_modules/fixture
printf 'dependency\n' > node_modules/fixture/index.js
case ${TAMPER:-} in
  modules-link) mv node_modules "$TEST_SANDBOX/outside-modules"; ln -s "$TEST_SANDBOX/outside-modules" node_modules ;;
  inner-link) ln -s "$TEST_SANDBOX/protected" node_modules/fixture/outside ;;
  file-link) ln -sf "$TEST_SANDBOX/protected" server.mjs ;;
esac
pwd > "$TEST_SANDBOX/incoming-path"
# Installed packages link their commands inside node_modules; that stays allowed.
mkdir -p node_modules/.bin
ln -sfn ../fixture/index.js node_modules/.bin/fixture
SH
cat > "$sandbox/bin/findmnt" <<'SH'
#!/usr/bin/env bash
if [[ -e $TEST_SANDBOX/fail-mount ]]; then echo ro,nosuid,nodev; else echo rw,nosuid,nodev; fi
SH
cat > "$sandbox/bin/nsenter" <<'SH'
#!/usr/bin/env bash
shift 4
exec "$@"
SH
printf '#!/usr/bin/env bash\necho 200\n' > "$sandbox/bin/curl"
printf '#!/usr/bin/env bash\nexit 0\n' > "$sandbox/bin/restorecon"
chmod +x "$sandbox/bin/"*
sed -e 's|^api=.*|api=$TEST_SANDBOX/live|' \
  -e 's|^dart_parent=.*|dart_parent=$TEST_SANDBOX/state|' \
  -e 's|^dart_dropin_dir=.*|dart_dropin_dir=$TEST_SANDBOX/dropins|' \
  -e 's|^deploy_user=.*|deploy_user=$(id -un)|' \
  -e 's|^service_users=.*|service_users=$(id -un)|' \
  -e "s|^legacy_user=.*|legacy_user=$slot_legacy_user|" \
  -e 's|^code_owner=.*|code_owner=$(id -un)|' \
  -e 's/\$EUID != 0 || //' \
  -e 's|-o root -g root|-o "$dart_user" -g "$dart_group"|' \
  -e 's|"\$dart_parent" root:root 755|"$dart_parent" "$dart_user:$dart_group" 755|' \
  -e 's|/proc/\$pid/environ|$TEST_SANDBOX/service-environ|g' \
  -e '/^check_staged_payload "\$work" ||$/i eval "${BEFORE_CHECK:-:}"' \
  -e '/^# Preserve local configuration, ownership and attributes\./i eval "${AFTER_CHECK:-:}"' \
  "$script" > "$sandbox/receiver"
[[ $(grep -c '_CHECK:-:}"$' "$sandbox/receiver") == 2 ]]
export TEST_SANDBOX="$sandbox" TEST_SLOT="$slot"
chmod -R go-w "$sandbox/live"
bash -euc '
  export PATH="$TEST_SANDBOX/bin:$PATH"
  sandbox=$TEST_SANDBOX
  cache=$sandbox/state/financials
  dropin="$sandbox/dropins/90-dart-financial-cache.conf"
  release() {
    { printf "%s\n" "$1"; cat "$sandbox/incoming.tar"; } | bash "$sandbox/receiver"
  }
  : > "$sandbox/service-environ"
  : > "$sandbox/api.env"
  printf "1\n" > "$sandbox/invocation"
  for legacy_mode in deploy validate; do
    if printf "%s\n" "$legacy_mode" | bash "$sandbox/receiver" 2> "$sandbox/legacy-mode.log"; then
      echo "Receiver accepted an unversioned legacy request before cutover" >&2
      exit 1
    fi
    grep -Fxq "Invalid release mode." "$sandbox/legacy-mode.log"
    [[ ! -e $sandbox/live.deploy.lock ]]
  done
  refused() {
    if release deploy-dart-cache-v1 2> "$sandbox/refused.log"; then
      echo "Receiver accepted $1" >&2
      exit 1
    fi
    [[ ! -e $cache && ! -e $dropin && ! -e $sandbox/service-actions ]]
  }
  for unit_user in "" root nobody "$(id -un)x"; do
    printf "%s\n" "$unit_user" > "$sandbox/unit-user"
    refused "the unit user \"$unit_user\""
    grep -Fq "allowed service account" "$sandbox/refused.log"
  done
  rm -- "$sandbox/unit-user"
  printf "not-the-primary-group\n" > "$sandbox/unit-group"
  refused "a unit group other than the primary group"
  : > "$sandbox/unit-group"
  release validate-dart-cache-v1
  rm -- "$sandbox/unit-group"
  touch "$sandbox/dynamic-user"
  refused "a dynamic user"
  rm -- "$sandbox/dynamic-user"
  printf "protected\n" > "$sandbox/protected"
  chmod 0600 "$sandbox/protected"
  for tamper in modules-link inner-link file-link; do
    rm -rf -- "$sandbox/outside-modules"
    TAMPER=$tamper refused "a staged $tamper"
    [[ $(stat -c %a "$sandbox/protected") == 600 ]]
  done
  [[ ! -d $sandbox/outside-modules ]] || [[ $(stat -c %a "$sandbox/outside-modules") != 755 ]]
  touch "$sandbox/stale-process"
  refused "a process that does not run as the unit user"
  grep -Fq "Restart it first" "$sandbox/refused.log"
  rm -- "$sandbox/stale-process"
  ln -s "$sandbox/protected" "$sandbox/live/node_modules/outside"
  if [[ $TEST_SLOT == isolated ]]; then
    refused "live code linking outside its directory"
  fi
  rm -- "$sandbox/live/node_modules/outside"
  chmod g+w "$sandbox/live/server.mjs"
  if [[ $TEST_SLOT == isolated ]]; then
    refused "group-writable code for an isolated account"
    grep -Fq "not owned or writable" "$sandbox/refused.log"
  else
    release validate-dart-cache-v1
  fi
  chmod g-w "$sandbox/live/server.mjs"
  printf "local settings fixture\n" > "$sandbox/live/api.env"
  chmod 0600 "$sandbox/live/api.env" "$sandbox/live/server.mjs"
  cp "$sandbox/incoming.tar" "$sandbox/complete.tar"
  tar --delete -f "$sandbox/incoming.tar" ./issuer-market-coverage-provider.mjs
  if release validate-dart-cache-v1 2> "$sandbox/missing-module.log"; then
    echo "Receiver accepted a release missing issuer coverage" >&2
    exit 1
  fi
  grep -Fxq "Release is missing issuer-market-coverage-provider.mjs." "$sandbox/missing-module.log"
  mkdir "$sandbox/legacy"
  tar -xf "$sandbox/incoming.tar" -C "$sandbox/legacy"
  printf "pre-coverage runtime\n" > "$sandbox/legacy/server.mjs"
  tar -cf "$sandbox/incoming.tar" -C "$sandbox/legacy" .
  release validate-dart-cache-v1
  mv "$sandbox/complete.tar" "$sandbox/incoming.tar"
  release validate-dart-cache-v1
  if FAIL_STAGE=1 release deploy-dart-cache-v1; then
    echo "Receiver accepted a failed dependency installation" >&2
    exit 1
  fi
  [[ ! -e $cache && ! -e $dropin && ! -e $sandbox/service-actions ]]
  printf "FINANCE_STORAGE_SYNC=1\n" > "$sandbox/api.env"
  if release validate-dart-cache-v1 || release deploy-dart-cache-v1; then
    echo "Receiver accepted pending storage sync with a healthy legacy process" >&2
    exit 1
  fi
  printf "DART_FINANCIAL_CACHE_VERIFY=0\n" > "$sandbox/api.env"
  if release deploy-dart-cache-v1; then
    echo "Receiver accepted an EnvironmentFile override of managed verification" >&2
    exit 1
  fi
  printf "DART_FINANCIAL_CACHE_DIR=%s\n" "$sandbox/alternate" > "$sandbox/inline-environment"
  printf "FINANCE_STORAGE_SYNC=0\n" > "$sandbox/api.env"
  if release validate-dart-cache-v1; then
    echo "Receiver accepted a loaded systemd cache override" >&2
    exit 1
  fi
  rm -- "$sandbox/inline-environment"
  printf "FINANCE_STORAGE_SYNC=1\n" > "$sandbox/manager-environment"
  if release deploy-dart-cache-v1; then
    echo "Receiver accepted manager-level storage sync" >&2
    exit 1
  fi
  rm -- "$sandbox/manager-environment"
  printf "FINANCE_STORAGE_SYNC=\0420\042\n" > "$sandbox/api.env"
  release validate-dart-cache-v1
  printf "FINANCE_STORAGE_SYNC=\0470\047\n" > "$sandbox/api.env"
  release validate-dart-cache-v1
  touch "$sandbox/pending-unit"
  if release deploy-dart-cache-v1; then
    echo "Receiver accepted a unit with pending daemon reload" >&2
    exit 1
  fi
  rm -- "$sandbox/pending-unit"
  release validate-dart-cache-v1
  printf "FINANCE_STORAGE_SYNC=1\0" > "$sandbox/service-environ"
  if release validate-dart-cache-v1; then
    echo "Validation accepted enabled storage sync" >&2
    exit 1
  fi
  printf "DART_FINANCIAL_CACHE_DIR=%s\0" "$sandbox/alternate" > "$sandbox/service-environ"
  if release validate-dart-cache-v1; then
    echo "Validation accepted a conflicting cache override" >&2
    exit 1
  fi
  [[ ! -e $cache && ! -e $sandbox/service-actions ]]
  : > "$sandbox/service-environ"
  if FAIL_DART_CONFIGURATION=1 release deploy-dart-cache-v1; then
    echo "Expected first deployment to roll back" >&2
    exit 1
  fi
  [[ ! -e $dropin && -d $cache && ! -s $sandbox/service-environ ]]
  actions=$(cat "$sandbox/service-actions")
  mkdir "$sandbox/live/.dart-cache"
  printf legacy > "$sandbox/live/.dart-cache/005930-0.json"
  if release validate-dart-cache-v1; then
    echo "Validation accepted an unmigrated legacy snapshot" >&2
    exit 1
  fi
  printf "[Service]\nEnvironment=DART_FINANCIAL_CACHE_DIR=%s\nEnvironment=DART_FINANCIAL_CACHE_VERIFY=1\nReadWritePaths=%s\n" "$cache" "$cache" > "$dropin"
  if release deploy-dart-cache-v1; then
    echo "Deployment accepted unmigrated snapshots with a staged drop-in" >&2
    exit 1
  fi
  [[ ! -e $cache/005930-0.json && $(cat "$sandbox/service-actions") == "$actions" ]]
  install -m 0600 "$sandbox/live/.dart-cache/005930-0.json" "$cache/005930-0.json"
  if release deploy-dart-cache-v1; then
    echo "Deployment accepted a drop-in that was not active before release" >&2
    exit 1
  fi
  [[ $(cat "$sandbox/service-actions") == "$actions" ]]
  rm -- "$dropin"
  release validate-dart-cache-v1
  snapshot=$(stat -c "%i:%a:%u:%g" "$cache/005930-0.json")
  # Whatever happens to the incoming directory after the check is not installed.
  export AFTER_CHECK="chmod 0777 \"\$(cat $sandbox/incoming-path)\"; ln -sfn $sandbox/protected \"\$(cat $sandbox/incoming-path)/package-lock.json\""
  release deploy-dart-cache-v1
  unset AFTER_CHECK
  [[ ! -L $sandbox/live/package-lock.json ]]
  if grep -q protected "$sandbox/live/package-lock.json"; then
    echo "Installed a file swapped in after the check" >&2
    exit 1
  fi
  [[ $(stat -c %a "$sandbox/protected") == 600 ]]
  [[ -L $sandbox/live/node_modules/.bin/fixture ]]
  [[ $(stat -c "%i:%a:%u:%g" "$cache/005930-0.json") == "$snapshot" ]]
  [[ $(cat "$cache/005930-0.json") == legacy ]]
  [[ $(stat -c %a "$cache") == 700 ]]
  # Installed with umask 077, published readable and never writable by others.
  [[ $(stat -c %a "$sandbox/live/node_modules/fixture") == 755 ]]
  [[ $(stat -c %a "$sandbox/live/node_modules/fixture/index.js") == 644 ]]
  [[ $(stat -c %a "$sandbox/live/server.mjs") == 644 ]]
  [[ -z $(find "$sandbox/live" ! -type l -perm /022 -print -quit) ]]
  [[ $(stat -c %a "$sandbox/live/api.env") == 600 ]]
  diff -u <(printf "[Service]\\nEnvironment=DART_FINANCIAL_CACHE_DIR=%s\\nEnvironment=DART_FINANCIAL_CACHE_VERIFY=1\\nReadWritePaths=%s\\n" "$cache" "$cache") "$dropin"
  actions=$(cat "$sandbox/service-actions")
  printf "FINANCE_STORAGE_SYNC=1\n" > "$sandbox/api.env"
  if release redeploy-dart-cache-v1; then
    echo "Managed redeploy accepted pending storage sync" >&2
    exit 1
  fi
  [[ $(cat "$sandbox/service-actions") == "$actions" ]]
  printf "FINANCE_STORAGE_SYNC=0\n" > "$sandbox/api.env"
  release validate-dart-cache-v1
  release deploy-dart-cache-v1
  [[ $(cat "$sandbox/service-actions") == "$actions" ]]
  release redeploy-dart-cache-v1
  [[ $(cat "$sandbox/service-actions") != "$actions" ]]
  actions=$(cat "$sandbox/service-actions")
  mkdir "$sandbox/next"
  tar -xf "$sandbox/incoming.tar" -C "$sandbox/next"
  printf "manually staged runtime\n" > "$sandbox/next/server.mjs"
  tar -cf "$sandbox/incoming.tar" -C "$sandbox/next" .
  cp -- "$sandbox/next/server.mjs" "$sandbox/live/server.mjs"
  release deploy-dart-cache-v1
  [[ $(cat "$sandbox/service-actions") != "$actions" ]]
  printf "replacement runtime\n" > "$sandbox/next/server.mjs"
  tar -cf "$sandbox/incoming.tar" -C "$sandbox/next" .
  if FAIL_DART_CONFIGURATION=1 release deploy-dart-cache-v1; then
    echo "Expected release to roll back after its configuration check failed" >&2
    exit 1
  fi
  cmp -s "$sandbox/live/server.mjs" <(printf "manually staged runtime\\n")
  [[ $(stat -c "%i:%a:%u:%g" "$cache/005930-0.json") == "$snapshot" ]]
  [[ $(cat "$cache/005930-0.json") == legacy && -f $dropin ]]
  tail -n 1 "$sandbox/service-actions" | grep -Fxq restart
'
echo "Oracle persistent DART cache validation, redeploy and rollback passed ($slot account)"
done

# A listed account with uid 0 is still refused.
sed -e 's|^service_users=.*|service_users=root|' "$sandbox/receiver" > "$sandbox/receiver-root"
printf 'root\n' > "$sandbox/unit-user"
if printf 'validate-dart-cache-v1\n' | PATH="$sandbox/bin:$PATH" bash "$sandbox/receiver-root" 2> "$sandbox/refused.log"; then
  echo 'Receiver accepted uid 0 as the service account' >&2
  exit 1
fi
grep -Fq 'allowed service account' "$sandbox/refused.log"
rm -- "$sandbox/unit-user"

# The real entry point probes in the API process before starting other providers.
touch "$sandbox/not-a-directory"
if env -i DART_FINANCIAL_CACHE_VERIFY=1 DART_FINANCIAL_CACHE_DIR="$sandbox/not-a-directory/cache" FINANCE_LOCAL_INDEX_RESEARCH=1 \
  "$(command -v node)" "$repo/vps-api/server.mjs" 2> "$sandbox/startup.log"; then
  echo 'API started with an unusable DART cache' >&2
  exit 1
fi
grep -Fqx '{"event":"dart-financial-cache-error","stage":"directory-prepare","osCode":"ENOTDIR"}' "$sandbox/startup.log"
if grep -Fq "$sandbox" "$sandbox/startup.log"; then
  echo 'API startup logged the private DART cache path' >&2
  exit 1
fi

if env -i DART_FINANCIAL_CACHE_VERIFY=1 FINANCE_STORAGE_SYNC=1 DART_FINANCIAL_CACHE_DIR="$sandbox/not-a-directory/cache" \
  "$(command -v node)" "$repo/vps-api/server.mjs" 2> "$sandbox/storage-startup.log"; then
  echo 'API started with storage sync enabled in verified DART cache mode' >&2
  exit 1
fi
grep -Fq 'Verified DART cache mode requires financial storage sync to be disabled' "$sandbox/storage-startup.log"
if grep -Fq 'dart-financial-cache-error' "$sandbox/storage-startup.log"; then
  echo 'API touched the DART cache before rejecting storage sync' >&2
  exit 1
fi
