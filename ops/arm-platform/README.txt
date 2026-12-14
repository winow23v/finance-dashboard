# ARM general-purpose program host

Applied 2026-12-09 on `finance-worker-arm` (OL9 aarch64, 2 vCPU / 10 GiB, SELinux enforcing). `install.sh` is idempotent.

- Rootless Podman 5.8 + Quadlet under the unprivileged `apprun` account (no shell, linger on, own subuid range).
- Total budget for all containers: `user-<uid>.slice` CPU 150 %, memory high 6 G / max 7 G, 1024 tasks. Each container sets its own
  `Memory`, `PidsLimit`, `--cpus`, read-only rootfs, `DropCapability=ALL`, `NoNewPrivileges`.
- Add a program: copy `example.container` to `/var/lib/apprun/.config/containers/systemd/<name>.container`, then
  `sudo systemctl --user -M apprun@ daemon-reload && sudo systemctl --user -M apprun@ start <name>`.
- Secrets: pass per program with `Secret=`/`EnvironmentFile=` owned by `apprun`; never the monitoring or finance keys.
- Per-program layout: `sudo new-app <name> <image> [mem] [cpus]` creates `/var/lib/apprun/apps/<name>/data` (mounted at `/data`) and a Quadlet with the
  standard limits. Programs keep state only in `data`; everything else is read-only and disposable.
- Monitoring: `apps-health.timer` (1 min) writes `/var/lib/finance-worker/health/apps.json` (`failed` lists crash-looping, failed, start-limit and
  oom-killed programs). `finance-monitor-export` (backup `.bak-20261209`) now also returns it as `apps`; the AMD parser ignores unknown keys (verified in
  `parse_sample`). AMD `arm_watch.py` now alerts on it (rule `apps`: raised after 2 samples ≈ 10 min, one message per incident, one `[복구]` message after 2 clean samples, one extra message if another app joins an ongoing incident; a missing or >15 min old report is ignored, not treated as failure). Kernel OOM kills alert as before.
- Backup/restore: `apps-backup.timer` daily 03:30 archives each `data` dir into `/var/lib/apprun/backups` (7 kept, skipped above 80 % disk).
  These are on the same disk: copy off-host before relying on them (no off-host target exists yet). Restore: stop the program,
  `tar -C / -xzf <archive>`, start it.
- Logs: journald capped (`SystemMaxUse=1G`, keep 4G free, 30 days); container logs go to journald.
- Updates: images with `AutoUpdate=registry` are updated by `podman auto-update` (enable `podman-auto-update.timer` for `apprun` per program only after
  pinning a tag you trust). OS: `sudo dnf updates --security` weekly, `dnf upgrade --security`, reboot only for kernel/glibc, then check `app` units and
  the AMD guest watch. Never run `dnf` unattended on this host without approval.
- Self-hosted runner: **not registered.** Required before it is: runner on a separate account (not `apprun`, no podman socket, no sudo), repo
  set to ignore fork PR workflows (no `pull_request` triggers on `arm-apps`), only `workflow_dispatch`/protected branch, environment with required
  reviewers, ephemeral (`--ephemeral`) registration, no production secrets on the host.
- Not touched: sshd, firewall, `finmon` monitoring account, `finance-worker-health.timer`. Disk: 20 GB free; prune with `podman system prune`.

## Program deployment (prepared, not installed)
`deploy/` holds a restricted, rollback-capable deploy path for any program on this host:
- `arm-deploy.sh` (root, `/usr/local/sbin/arm-deploy`): `deploy <app> <repo@sha256:digest>` | `rollback <app>` | `status <app>`. Only apps opted in with
  `/etc/arm-deploy/apps.d/<app>` (`prefix=<registry/repo>`, `wait=<s>`), only digest-pinned images under that prefix; takes a pre-deploy data archive (3 kept),
  pulls as `apprun`, edits the Quadlet `Image=` atomically, restarts, requires the unit active with no restart for `wait` seconds, otherwise restores the previous image
  automatically (exit 6). One deploy at a time (flock). Tested on this host with a throw-away app: good deploy, failing image rolled back automatically, manual rollback, rejected tag-only /
  wrong-prefix / unknown-app requests (all removed afterwards).
- `arm-deploy-entry.sh`: forced command for one SSH key; accepts exactly `deploy|rollback|status` and passes validated arguments to `sudo arm-deploy`.
- `install-deploy.sh '<ssh-ed25519 pubkey>' <AMD private IP>`: creates the `armdeploy` account (restricted key `restrict,from=AMD IP,command=...`, sudoers limited to `arm-deploy`).
  **Not run**: it adds a login path and a sudoers rule, so it needs the owner's go-ahead and the public key.
- Route: GitHub-hosted Actions cannot reach the ARM host (no public IP). Actions -> AMD (existing restricted deploy key) -> `ssh -J` to `armdeploy@ARM`. The AMD side must
  only be allowed to run the fixed jump command; design that hop together with the key owner before enabling.
- Per-program secrets: `/etc/apps/<name>.env` (root:apprun 0640) referenced by `EnvironmentFile=` in the Quadlet; the value never goes into images, workflow logs or git.
  Limit: all programs share the `apprun` uid, so isolation between programs is container-level (own rootfs, own `data` dir, SELinux labels), not uid-level. A program that must not
  see another's env file needs its own account (`new-app --user`, not built yet).
- Data/logs/backups per program live under `/var/lib/apprun/apps/<name>/`, journald `-t <name>`, `backups/<name>-*.tar.gz`.
- Rollout order for a new program: `new-app` -> add Quadlet env -> opt in `apps.d` -> first deploy by digest -> watch `apps.json` / the AMD `apps` alert.
