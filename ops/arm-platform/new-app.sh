#!/bin/bash
# Usage (root): new-app.sh <name> <image> [memory e.g. 256m] [cpus e.g. 0.5]
# Creates /var/lib/apprun/apps/<name>/data and a Quadlet that mounts it, with the standard limits. Starting it is a separate step.
set -euo pipefail
name=${1:?name}; image=${2:?image}; mem=${3:-256m}; cpus=${4:-0.5}
[[ $name =~ ^[a-z][a-z0-9-]{1,30}$ ]] || { echo "bad name" >&2; exit 2; }
[[ $image =~ ^[a-z0-9./_:@-]+$ ]] || { echo "bad image" >&2; exit 2; }
install -d -o apprun -g apprun -m 0750 "/var/lib/apprun/apps/$name" "/var/lib/apprun/apps/$name/data"
q=/var/lib/apprun/.config/containers/systemd/$name.container
[ ! -e "$q" ] || { echo "exists: $q" >&2; exit 1; }
cat > "$q" <<UNIT
[Unit]
Description=Program $name
[Container]
Image=$image
ReadOnly=true
Tmpfs=/tmp:rw,noexec,nosuid,size=64m
Volume=/var/lib/apprun/apps/$name/data:/data:Z
DropCapability=ALL
NoNewPrivileges=true
PidsLimit=256
Memory=$mem
PodmanArgs=--cpus=$cpus --memory-swap=$mem
LogDriver=journald
AutoUpdate=registry
[Service]
Restart=on-failure
RestartSec=10
StartLimitIntervalSec=600
StartLimitBurst=5
[Install]
WantedBy=default.target
UNIT
chown apprun:apprun "$q"; chmod 0640 "$q"
echo "created $q; start: systemctl --user -M apprun@ daemon-reload && systemctl --user -M apprun@ start $name"
