Production monitor code imported from AMD /home/rocky/oci-arm-monitor on 2026-12-09 (scripts/*.py) and /etc/systemd/system (units/, secrets excluded;
telegram.env, ntfy.env, arm-ssh/ are never in git). SHA256SUMS = hashes of what runs on AMD. Verify: `./verify-deployed.sh`.
Only deliberate change vs. what was found there: scripts/arm_watch.py (rule `apps`, installed 2026-12-09; backup arm_watch.py.bak-20261209 on AMD).
Tests: `cd scripts && python3 -m unittest test_arm_watch_apps`.
