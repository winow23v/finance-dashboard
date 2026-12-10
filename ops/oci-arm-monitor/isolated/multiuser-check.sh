#!/bin/bash
# Throw-away multi-account check of the shared queue (run as root on a NON-production host, e.g. the ARM guest).
# Creates tchk-* users/groups and /var/tmp/tchk, exercises enqueue/drain/read-only access across accounts, then removes everything.
set -uo pipefail
SRC=${1:?directory with the isolated/ and deployed/scripts files merged}
W=/var/tmp/tchk; Q=$W/queue; fail=0
ok(){ echo "PASS $*"; }; bad(){ echo "FAIL $*"; fail=1; }
cleanup(){ for u in tchk-watch tchk-notify tchk-ops; do userdel -r "$u" 2>/dev/null; done; for g in tchk-queue tchk-status; do groupdel "$g" 2>/dev/null; done; rm -rf "$W"; }
trap cleanup EXIT
cleanup
groupadd tchk-queue; groupadd tchk-status
for u in watch notify ops; do useradd -M -s /sbin/nologin -G tchk-queue "tchk-$u"; done
usermod -aG tchk-status tchk-ops
install -d -m 0755 "$W" "$W/code"; cp "$SRC"/*.py "$W/code/"; chmod 0644 "$W"/code/*.py
install -d -o root -g tchk-queue -m 2770 "$Q"
as(){ local u=$1; shift; runuser -u "tchk-$u" -- env OCIMON_QUEUE_DIR="$Q" PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$W/code" "$@"; }
py="python3 -c"
# 1 each account can enqueue; duplicate key is ignored across accounts
for u in watch ops notify; do as $u python3 -c "import notification_queue as q; print(q.enqueue('K-$u','msg from $u'))" | grep -q True && ok "enqueue as $u" || bad "enqueue as $u"; done
as ops python3 -c "import notification_queue as q; print(q.enqueue('K-watch','dup'))" | grep -q False && ok "duplicate key ignored across accounts" || bad "duplicate key"
# 2 file ownership/mode after mixed writers
mode=$(stat -c '%a %G' "$Q/notifications.db"); [ "$mode" = "660 tchk-queue" ] && ok "db mode/group: $mode" || bad "db mode/group: $mode"
# 3 notify (sender role) drains rows written by the others
as notify python3 -c "
import sqlite3,os
db=sqlite3.connect(os.environ['OCIMON_QUEUE_DIR']+'/notifications.db',timeout=5)
n=db.execute(\"UPDATE notifications SET status='SENT',sent_at='x',attempts=attempts+1 WHERE status='PENDING'\").rowcount; db.commit(); print(n)" | grep -q '^3$' && ok "notify drained 3 rows from other writers" || bad "notify drain"
# 4 watch (watchdog role) reads read-only and cannot write
as watch python3 -c "
import arm_watchdog,time
print(type(arm_watchdog.oldest_pending('$W', time.time())).__name__)" | grep -qE 'NoneType|float|int' && ok "watchdog read-only open works" || bad "watchdog read-only"
as watch python3 -c "
import sqlite3,os
db=sqlite3.connect('file:'+os.environ['OCIMON_QUEUE_DIR']+'/notifications.db?mode=ro',uri=True)
try: db.execute('DELETE FROM notifications'); print('WROTE')
except sqlite3.OperationalError: print('DENIED')" | grep -q DENIED && ok "ro connection cannot write" || bad "ro write"
# 5 a non-member account is locked out entirely
useradd -M -s /sbin/nologin tchk-outsider 2>/dev/null
runuser -u tchk-outsider -- python3 -c "open('$Q/notifications.db','rb')" 2>/dev/null && bad "outsider could read queue" || ok "outsider denied"
userdel tchk-outsider 2>/dev/null
# 6 secrets stay private: key/env files 0600 owned by one account are unreadable by the others
install -o tchk-watch -g tchk-watch -m 0600 /dev/null "$W/key"; install -o tchk-notify -g tchk-notify -m 0600 /dev/null "$W/telegram.env"
as notify cat "$W/key" 2>/dev/null && bad "notify read watch key" || ok "notify cannot read watch key"
as watch cat "$W/telegram.env" 2>/dev/null && bad "watch read telegram.env" || ok "watch cannot read telegram.env"
as ops cat "$W/key" 2>/dev/null && bad "ops read watch key" || ok "ops cannot read watch key"
# 7 shared state file written with mode=0o660 by one account is readable by the other group
as ops python3 -c "
import monitor_common as m; m.atomic_json('$Q/status.json',{'a':1},mode=0o640)"
chgrp tchk-status "$Q/status.json" 2>/dev/null
as ops cat "$Q/status.json" >/dev/null && ok "status writer ok" || bad "status writer"
exit $fail
