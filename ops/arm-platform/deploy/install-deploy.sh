#!/bin/bash
# Run as root on the ARM host. Usage: install-deploy.sh '<one ssh public key line>' <allowed-from-ip = AMD private address>
# Creates the restricted `armdeploy` account. Per-app opt-in is separate: /etc/arm-deploy/apps.d/<app>.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); key=${1:?public key line}; from=${2:?allowed-from-ip (AMD private address)}
[[ $key =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [^\"\']*)?$ ]] || { echo "need an ssh-ed25519 public key" >&2; exit 2; }
id armdeploy >/dev/null 2>&1 || useradd -m -s /bin/bash armdeploy
install -m 0755 "$here/arm-deploy.sh" /usr/local/sbin/arm-deploy
install -m 0755 -o root -g root "$here/arm-deploy-entry.sh" /usr/local/libexec/arm-deploy-entry
install -d -m 0755 /etc/arm-deploy /etc/arm-deploy/apps.d
echo 'armdeploy ALL=(root) NOPASSWD: /usr/local/sbin/arm-deploy' > /etc/sudoers.d/arm-deploy; chmod 0440 /etc/sudoers.d/arm-deploy; visudo -cf /etc/sudoers.d/arm-deploy >/dev/null
install -d -o armdeploy -g armdeploy -m 0700 /home/armdeploy/.ssh
printf 'restrict,from="%s",command="/usr/local/libexec/arm-deploy-entry" %s\n' "$from" "$key" > /home/armdeploy/.ssh/authorized_keys
chown armdeploy:armdeploy /home/armdeploy/.ssh/authorized_keys; chmod 0600 /home/armdeploy/.ssh/authorized_keys
restorecon -R /home/armdeploy/.ssh /usr/local/sbin/arm-deploy /usr/local/libexec/arm-deploy-entry 2>/dev/null || true
echo "installed; enable an app with: echo 'prefix=<registry/repo>' > /etc/arm-deploy/apps.d/<app>"
