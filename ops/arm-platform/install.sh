#!/bin/bash
# Idempotent installer for the ARM general-purpose program host. Run as root on the ARM host (Oracle Linux 9, podman installed).
# Rootless Podman + Quadlet under the unprivileged `apprun` account, SELinux stays enforcing.
# It never touches sshd, the firewall, the finmon monitoring account, or existing timers.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
id apprun >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/apprun --shell /sbin/nologin apprun
grep -q '^apprun:' /etc/subuid || usermod --add-subuids 200000-265535 --add-subgids 200000-265535 apprun
loginctl enable-linger apprun
uid=$(id -u apprun)
install -d -o apprun -g apprun -m 0750 /var/lib/apprun /var/lib/apprun/.config /var/lib/apprun/.config/containers /var/lib/apprun/.config/containers/systemd
install -d -m 0755 "/etc/systemd/system/user-$uid.slice.d" /etc/systemd/system/user@.service.d
install -m 0644 "$here/user-limits.conf" "/etc/systemd/system/user-$uid.slice.d/10-limits.conf"
install -m 0644 "$here/delegate.conf" /etc/systemd/system/user@.service.d/10-delegate.conf
install -m 0644 -o apprun -g apprun "$here/example.container" /var/lib/apprun/example.container.sample
install -m 0755 "$here/apps-health.py" /usr/local/libexec/apps-health.py
install -m 0755 "$here/apps-backup.sh" /usr/local/libexec/apps-backup.sh
install -m 0755 "$here/new-app.sh" /usr/local/sbin/new-app
for unit in apps-health.service apps-health.timer apps-backup.service apps-backup.timer; do install -m 0644 "$here/$unit" /etc/systemd/system/$unit; done
install -d -m 0755 /etc/systemd/journald.conf.d /var/lib/apprun/apps
install -m 0644 "$here/journald-apps.conf" /etc/systemd/journald.conf.d/10-apps.conf
chown apprun:apprun /var/lib/apprun/apps
systemctl daemon-reload
systemctl restart systemd-journald
systemctl enable --now apps-health.timer apps-backup.timer
systemctl restart "user@$uid.service"
echo "installed; apprun uid=$uid"
