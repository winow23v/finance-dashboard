#!/bin/bash
# /usr/local/sbin/arm-deploy <deploy|rollback|status> <app> [image@sha256:digest]   (root only; reached through arm-deploy-entry)
# Per-app opt-in: /etc/arm-deploy/apps.d/<app> with `prefix=<registry/repo>` and optional `wait=<seconds>`. Only digest-pinned images under that prefix.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
cd /  # runuser keeps the caller cwd, which the apprun user cannot enter
action=${1:-}; app=${2:-}; image=${3:-}
Q=/var/lib/apprun/.config/containers/systemd; ST=/var/lib/apprun/deploy-state; CONF=/etc/arm-deploy/apps.d
ux(){ runuser -u apprun -- env XDG_RUNTIME_DIR=/run/user/985 "$@"; }
log(){ logger -t arm-deploy -- "$app: $*"; echo "$*"; }
[[ $action =~ ^(deploy|rollback|status)$ ]] || { echo "usage: deploy|rollback|status <app> [image]" >&2; exit 2; }
[[ $app =~ ^[a-z][a-z0-9-]{1,30}$ ]] || { echo "bad app name" >&2; exit 2; }
[ -f "$CONF/$app" ] || { echo "app not enabled for deploys: $app" >&2; exit 3; }
[ -f "$Q/$app.container" ] || { echo "no quadlet for $app" >&2; exit 3; }
prefix=$(sed -n 's/^prefix=//p' "$CONF/$app" | head -1); wait_s=$(sed -n 's/^wait=//p' "$CONF/$app" | head -1); wait_s=${wait_s:-20}
[[ $prefix =~ ^[a-z0-9./_-]+$ ]] || { echo "bad prefix in config" >&2; exit 3; }
[[ $wait_s =~ ^[0-9]{1,3}$ ]] || { echo "bad wait" >&2; exit 3; }
exec 9>/run/arm-deploy.lock; flock -w 120 9 || { echo "another deploy is running" >&2; exit 4; }
install -d -o root -g root -m 0750 "$ST/$app"
current(){ sed -n 's/^Image=//p' "$Q/$app.container" | head -1; }
set_image(){  # $1 = image; atomic edit of the Quadlet keeping owner/mode
  local tmp; tmp=$(mktemp "$Q/.$app.XXXXXX"); sed "s|^Image=.*|Image=$1|" "$Q/$app.container" > "$tmp"
  chown apprun:apprun "$tmp"; chmod 0640 "$tmp"; mv "$tmp" "$Q/$app.container"; }
healthy(){  # active for the whole wait window without a restart
  local n0 n1; n0=$(ux systemctl --user show "$app" -p NRestarts --value 2>/dev/null || echo x); local t=0
  while [ "$t" -lt "$wait_s" ]; do sleep 2; t=$((t+2))
    [ "$(ux systemctl --user is-active "$app" 2>/dev/null)" = active ] || return 1
    n1=$(ux systemctl --user show "$app" -p NRestarts --value 2>/dev/null || echo y); [ "$n0" = "$n1" ] || return 1
  done; }
apply(){ ux systemctl --user daemon-reload; ux systemctl --user restart "$app" || true; }  # a failed start is judged by healthy(), not by set -e
case $action in
status) echo "image=$(current)"; echo "active=$(ux systemctl --user is-active "$app" || true)"; cat "$ST/$app/previous" 2>/dev/null | sed 's/^/previous=/' || true; exit 0;;
deploy)
  [[ $image =~ ^[a-z0-9./_-]+@sha256:[0-9a-f]{64}$ ]] || { echo "image must be name@sha256:<digest>" >&2; exit 2; }
  case $image in "$prefix"/*|"$prefix"@*) ;; *) echo "image outside allowed prefix $prefix" >&2; exit 2;; esac
  prev=$(current); [ "$prev" != "$image" ] || { log "already on $image"; exit 0; }
  data=/var/lib/apprun/apps/$app/data
  if [ -d "$data" ]; then ts=$(date -u +%Y%m%dT%H%M%SZ); tar -C / -czf "$ST/$app/predeploy-$ts.tar.gz" "${data#/}"; ls -1t "$ST/$app"/predeploy-*.tar.gz | tail -n +4 | xargs -r rm -f; fi
  ux podman pull -q "$image" >/dev/null || { log "pull failed: $image"; exit 5; }
  printf "%s\n" "$prev" > "$ST/$app/previous"; set_image "$image"; apply
  if healthy; then log "deployed $image (was $prev)"; exit 0; fi
  log "health check failed, rolling back to $prev"; set_image "$prev"; apply
  healthy && log "rolled back to $prev" || log "ROLLBACK ALSO UNHEALTHY: $prev"; exit 6;;
rollback)
  prev=$(cat "$ST/$app/previous" 2>/dev/null) || { echo "no previous image recorded" >&2; exit 3; }
  cur=$(current); ux podman image exists "$prev" || ux podman pull -q "$prev" >/dev/null || { log "previous image unavailable"; exit 5; }
  printf "%s\n" "$cur" > "$ST/$app/previous"; set_image "$prev"; apply
  healthy && { log "rolled back to $prev"; exit 0; } || { log "rollback unhealthy"; exit 6; };;
esac
