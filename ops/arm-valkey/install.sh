#!/bin/bash
# Run as root on the ARM host from this directory: sudo bash install.sh
# Idempotent. Creates passwords once (/etc/apps/finance-valkey/*.pass, root 0600), writes the ACL with SHA-256 hashes only,
# installs the Quadlet, the health timer and one firewalld rule (10.0.0.19 -> tcp/6379). Prints no secret.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
uid=$(id -u apprun)
secrets=/etc/apps/finance-valkey
app=/var/lib/apprun/apps/finance-valkey
conf=$app/conf
quadlet=/var/lib/apprun/.config/containers/systemd/finance-valkey.container
as_apprun() { (cd / && runuser -u apprun -- env XDG_RUNTIME_DIR=/run/user/$uid "$@"); }

install -d -o root -g root -m 0700 /etc/apps "$secrets"
for user in ops monitor finance-api; do
  [ -s "$secrets/$user.pass" ] || { openssl rand -hex 32 | tr -d '\n' > "$secrets/$user.pass"; chmod 0600 "$secrets/$user.pass"; }
done
hash() { sha256sum < "$secrets/$1.pass" | cut -d' ' -f1; }

install -d -o apprun -g apprun -m 0750 "$app"
[ -d "$conf" ] && as_apprun podman unshare rm -rf "$conf"
install -d -o apprun -g apprun -m 0700 "$conf"
install -o apprun -g apprun -m 0400 "$here/valkey.conf" "$conf/valkey.conf"
# default: disabled. ops: administration without persistence, replication or shutdown switches. monitor: INFO only.
# finance-api: cache namespaces only, plain string/hash/TTL commands.
cat > "$conf/users.acl" <<ACL
user default off resetpass resetkeys resetchannels -@all
user ops on #$(hash ops) ~* &* +@all -config|set -config|rewrite -save -bgsave -bgrewriteaof -shutdown -replicaof -slaveof -failover -module -debug -acl|save -acl|load -acl|setuser -acl|deluser
user monitor on #$(hash monitor) resetkeys resetchannels -@all +ping +info +dbsize
user finance-api on #$(hash finance-api) resetkeys ~cache:* ~toss:* ~market:* ~krx:* resetchannels -@all +ping +get +set +getex +mget +del +unlink +exists +expire +pexpire +ttl +pttl +hget +hset +hmget +hgetall +hdel +incr +incrby
ACL
chown apprun:apprun "$conf/users.acl"; chmod 0400 "$conf/users.acl"
# Readable only by the container user (uid 999 inside the apprun namespace).
as_apprun podman unshare chown -R 999:999 /var/lib/apprun/apps/finance-valkey/conf

install -o apprun -g apprun -m 0640 "$here/finance-valkey.container" "$quadlet"
install -o root -g root -m 0755 "$here/valkey-health.py" /usr/local/libexec/valkey-health.py
install -o root -g root -m 0644 "$here/valkey-health.service" "$here/valkey-health.timer" /etc/systemd/system/

rule='rule family="ipv4" source address="10.0.0.19/32" port port="6379" protocol="tcp" accept'
firewall-cmd --permanent --zone=public --query-rich-rule="$rule" >/dev/null || firewall-cmd --permanent --zone=public --add-rich-rule="$rule" >/dev/null
firewall-cmd --reload >/dev/null

systemctl daemon-reload
systemctl --user -M apprun@ daemon-reload
systemctl --user -M apprun@ restart finance-valkey.service
systemctl enable --now valkey-health.timer >/dev/null
echo installed
