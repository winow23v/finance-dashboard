#!/usr/bin/env bash
# Run a maintenance command as the API service account, with the environment,
# groups, path restrictions and umask of the running unit, inside the sandbox
# set below. Other unit restrictions are not copied. Run as root.
#
#   run-as-api.sh node krx-backfill.mjs --member --plan
#   run-as-api.sh --script ops/dart/queue-status.mjs /var/lib/finance-dart/financials
#
# A command runs in the unit's working directory. --script copies one local node
# script to a temporary readable directory, so it can be run from a checkout.
set -euo pipefail

service=finance-dashboard-api.service
service_users='rocky finance-api'
script_parent=/run

fail() { echo "$1" >&2; exit 1; }
[[ $EUID == 0 ]] || fail 'Run as root.'
(( $# )) || fail 'Usage: run-as-api.sh COMMAND [ARG...] | --script FILE [ARG...]'

property() { systemctl show -p "$1" --value "$service"; }

user=$(property User)
[[ " $service_users " == *" ${user:-none} "* && $(id -u -- "$user") != 0 ]] ||
  fail 'The API unit does not run as an allowed service account.'
directory=$(property WorkingDirectory)
[[ $directory == /* ]] || fail 'The API unit has no working directory.'

options=(--quiet --pipe --wait --collect
  -p "User=$user" -p "Group=$(id -gn -- "$user")" -p "WorkingDirectory=$directory"
  -p ProtectHome=tmpfs -p PrivateUsers=true -p PrivateTmp=true
  -p NoNewPrivileges=true -p ProtectSystem=strict)
# Whatever the unit hides or protects from the API stays hidden from the command.
for name in PassEnvironment UnsetEnvironment; do
  value=$(property "$name")
  [[ -z $value ]] || fail "$name= is not supported."
done
for name in SupplementaryGroups ReadWritePaths ReadOnlyPaths InaccessiblePaths UMask; do
  value=$(property "$name")
  [[ $value != *[\"\'\\]* ]] || fail "Quoted $name= values are not supported."
  [[ -z $value ]] || options+=(-p "$name=$value")
done

# Same precedence as the unit: Environment= first, then the environment files.
environment=$(property Environment)
[[ $environment != *[\"\'\\]* ]] || fail 'Quoted Environment= values are not supported.'
read -ra assignments <<< "$environment"
for assignment in "${assignments[@]}"; do
  options+=(-p "Environment=$assignment")
done
# systemd lists them in load order, so a later file still overrides an earlier one.
# As in the release receiver, only literal absolute paths are accepted.
file_entry='^(/[[:alnum:]_./-]+) [(]ignore_errors=(yes|no)[)]$'
files=$(property EnvironmentFiles)
while IFS= read -r entry; do
  [[ -n $entry ]] || continue
  [[ $entry =~ $file_entry ]] || fail 'Unsupported EnvironmentFiles= entry.'
  optional=
  [[ ${BASH_REMATCH[2]} == no ]] || optional=-
  options+=(-p "EnvironmentFile=$optional${BASH_REMATCH[1]}")
done <<< "$files"

command=("$@")
if [[ $1 == --script ]]; then
  [[ $# -ge 2 && -f $2 ]] || fail 'Pass the node script to run after --script.'
  staged=$(mktemp -d "$script_parent/finance-api-script.XXXXXXXX")
  trap 'rm -rf -- "$staged"' EXIT
  chmod 0755 "$staged"
  install -m 0644 -- "$2" "$staged/${2##*/}"
  command=(node "$staged/${2##*/}" "${@:3}")
fi

status=0
systemd-run "${options[@]}" -- "${command[@]}" || status=$?
exit "$status"
