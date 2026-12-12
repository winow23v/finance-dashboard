finance-valkey — shared short-lived cache on the ARM host (v3.2.3, installed 2026-12-11)

What runs
- Host: finance-worker-arm (OL9 aarch64), rootless Podman 5.8 + Quadlet under `apprun` (budget slice 7G / 150 % unchanged).
- Image: docker.io/valkey/valkey 9.2.2 (2026-12-09 security release), pinned to the linux/arm64 manifest
  sha256:4ee861433f97b007e0aa3b9aee8c8f3c1aa57b290dcd4af0da96849a7b2f6f4d. 9.0.9 was not used: its release notes lack
  CVE-2026-125943. Upgrade = new digest in finance-valkey.container, then `install.sh`.
- Address: 10.0.0.17:6379 (private only; no public IP on the ARM VNIC). Container: 512 MiB (swap 0), 0.5 CPU, 128 pids,
  read-only rootfs, all capabilities dropped, uid 999, tmpfs /data and /tmp, no volume (`--image-volume=ignore`).
- valkey.conf: maxmemory 256mb, allkeys-lru, protected-mode yes, save "", appendonly no. A restart empties the cache (tested).
  Nothing here is backed up: apps-backup only archives apps/*/data, which this program does not have.

Access
- ACL (users.acl, SHA-256 hashes only, read-only mount): default off; `ops` (admin, cannot change persistence, replication,
  shutdown, modules or ACLs); `monitor` (PING/INFO/DBSIZE); `finance-api` (keys cache:* toss:* market:* krx:*, plain
  string/hash/TTL commands; no KEYS/FLUSH/CONFIG/INFO/scripts).
- Passwords: ARM /etc/apps/finance-valkey/{ops,monitor,finance-api}.pass (root 0600, created once by install.sh).
  AMD /etc/finance-dashboard/valkey-api.env (root:rocky 0640): finance-api only; NOT loaded by finance-dashboard-api.
  Never in git, logs or command lines.
- Network: firewalld rich rule (public zone) 10.0.0.19/32 -> tcp/6379; OCI NSG `finance-worker-arm-valkey` on the ARM
  VNIC only, one stateful ingress rule 10.0.0.19/32 -> TCP 6379 (oci_valkey_nsg.py; subnet security list untouched,
  VNIC NAT route table checked unchanged). TLS: not used (private VCN, single allowed source, ACL auth). Revisit before
  anything sensitive is stored.

Monitoring
- apps-health.timer (existing) lists finance-valkey; failures, OOM kills, start-limit and >= 3 restarts reach the AMD `apps` alert.
- valkey-health.timer (1 min, root) -> /var/lib/finance-worker/health/valkey.json: memory vs maxmemory, clients, keys,
  hits/misses, evicted/expired, commands, ops/s. finance-monitor-export now also returns it as `valkey`
  (backup finance-monitor-export.bak-20261211); arm_watch ignores the key (no alert rule on these counters yet).
- AMD amd-valkey-probe.timer (5 min, rocky): AUTH + PING -> /var/lib/finance-valkey-probe/status.json; failures go to the
  journal only (no alert yet).

Future use (not connected; each source's caching terms must allow it first; FRED and Cboe/VIX data never go here)
- Cache namespaces: toss:quote, toss:ranking, market:us, krx:symbol, cache:metadata (TTL on every key).
- Separate review before use: ratelimit, lock, queue, worker:status. These need state that survives eviction/restart, so
  they must not share this allkeys-lru, non-persistent instance.
- Clients: the finance-api ACL has no INFO/HELLO/CLIENT; ioredis/node-redis handshakes need those added (or disabled) then.
  Valkey stays optional: the API must keep working with a short timeout and its local cache when Valkey is down.

Checks
- AMD: `/usr/bin/python3 -I /usr/local/libexec/amd-valkey-check.py --selftest` (as rocky): NOAUTH without login,
  WRONGPASS, NOPERM outside the namespace and for KEYS/FLUSHALL/CONFIG/INFO, SET/GET, TTL expiry, cleanup.

Rollback (stops only this program)
1. ARM: sudo systemctl --user -M apprun@ stop finance-valkey; rm /var/lib/apprun/.config/containers/systemd/finance-valkey.container;
   sudo systemctl --user -M apprun@ daemon-reload; rm -rf /var/lib/apprun/apps/finance-valkey (via `podman unshare` as apprun).
2. ARM: firewall-cmd --permanent --zone=public --remove-rich-rule='rule family="ipv4" source address="10.0.0.19/32" port port="6379" protocol="tcp" accept'; firewall-cmd --reload
3. ARM: systemctl disable --now valkey-health.timer; restore finance-monitor-export.bak-20261211; rm -r /etc/apps/finance-valkey
4. AMD: ssh oracle 'cd /tmp && /usr/bin/python - --rollback' < oci_valkey_nsg.py
5. AMD: systemctl disable --now amd-valkey-probe.timer; rm the two units, /usr/local/libexec/amd-valkey-check.py and
   /etc/finance-dashboard/valkey-api.env
