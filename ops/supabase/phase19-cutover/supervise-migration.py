#!/usr/bin/env python3
"""Run the migration CLI under a Linux child subreaper and PROVE that its whole process tree has exited (stdlib only, no root).

A process group alone cannot do this: a descendant that calls setsid() leaves the group. A child subreaper adopts every orphaned
descendant, so (1) escaped descendants stay findable and stoppable, and (2) waitpid() raising ECHILD means no descendant exists.

Usage: supervise-migration.py --check
       supervise-migration.py --proof FILE --run ID --log FILE --kill-wait SECONDS -- COMMAND [ARG...]
The command is the leader of its own process group. SIGINT/SIGTERM/SIGHUP, or the command exiting while descendants remain, stops
the tree: SIGTERM, wait, SIGKILL. Only descendants of this process are ever signalled (never by name).
FILE receives `run=ID result=starting pgid=0` (the command is not started if that fails), `run=ID result=running pgid=N`, then `run=ID result=proven|unproven pgid=N rc=N escaped=N`.
NOT covered: work handed to a process that is not a descendant (systemd-run, at, D-Bus activation, an existing daemon), and the
death of this supervisor itself (then no `proven` record is written and callers must treat the tree as unresolved).
Exit: the command's status (128+signal if it was signalled) | 125 tree not proven exited | 126 tracking unavailable.
"""
import argparse
import ctypes
import os
import signal
import subprocess
import sys
import time

PR_SET_CHILD_SUBREAPER, PR_GET_CHILD_SUBREAPER = 36, 37


def enable_subreaper():
    libc = ctypes.CDLL(None, use_errno=True)
    flag = ctypes.c_int(0)
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0 or libc.prctl(PR_GET_CHILD_SUBREAPER, ctypes.byref(flag), 0, 0, 0) != 0 or flag.value != 1:
        raise OSError('child subreaper is not available')


def proc_table():
    """pid -> (ppid, pgrp, state) for every visible process."""
    table = {}
    for name in os.listdir('/proc'):
        if name.isdigit():
            try:
                with open('/proc/%s/stat' % name, 'rb') as f:
                    fields = f.read().rsplit(b')', 1)[1].split()
                table[int(name)] = (int(fields[1]), int(fields[2]), fields[0])
            except (OSError, IndexError, ValueError):
                pass
    return table


def descendants(table):
    kids = {}
    for pid, (ppid, _, _) in table.items():
        kids.setdefault(ppid, []).append(pid)
    out, todo = [], [os.getpid()]
    while todo:
        for pid in kids.get(todo.pop(), []):
            out.append(pid)
            todo.append(pid)
    return out


def is_descendant(pid):
    table, me, seen = proc_table(), os.getpid(), set()
    while pid in table and pid not in seen:
        seen.add(pid)
        pid = table[pid][0]
        if pid == me:
            return True
    return False


def send(pid, sig):
    """Signal one descendant. The pidfd pins the process, and ancestry is re-checked after opening it (no PID-reuse mistake)."""
    try:
        fd = os.pidfd_open(pid)
    except OSError:
        return
    try:
        if is_descendant(pid):
            signal.pidfd_send_signal(fd, sig)
    except OSError:
        pass
    finally:
        os.close(fd)


def check():
    """Functional probe: an orphaned, setsid() grandchild must be adopted by this process and be waitable."""
    enable_subreaper()
    os.close(os.pidfd_open(os.getpid()))
    if os.getpid() not in proc_table():
        raise OSError('/proc is not usable')
    child = os.fork()
    if child == 0:
        if os.fork() == 0:
            os.setsid()
            time.sleep(0.05)
        os._exit(0)
    reaped = 0
    while True:
        try:
            os.waitpid(-1, 0)
            reaped += 1
        except ChildProcessError:
            break
    if reaped != 2:
        raise OSError('orphaned descendant was not adopted')


def record(path, line):
    tmp = path + '.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.write(fd, (line + '\n').encode())
    os.fsync(fd)
    os.close(fd)
    os.replace(tmp, path)
    d = os.open(os.path.dirname(os.path.abspath(path)), os.O_RDONLY)
    os.fsync(d)
    os.close(d)


def main():
    if sys.argv[1:] == ['--check']:
        try:
            check()
        except (OSError, AttributeError) as e:
            print('tracking unavailable: %s' % e, file=sys.stderr)
            return 126
        return 0
    ap = argparse.ArgumentParser()
    ap.add_argument('--proof', required=True)
    ap.add_argument('--run', required=True)
    ap.add_argument('--log', required=True)
    ap.add_argument('--kill-wait', type=float, default=10)
    ap.add_argument('command', nargs=argparse.REMAINDER)
    args = ap.parse_args()
    command = args.command[1:] if args.command[:1] == ['--'] else args.command

    requested = []
    for sg in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):       # before spawning: a stop request can never be lost
        signal.signal(sg, lambda *_: requested.append(1))
    log = open(args.log, 'a', buffering=1)

    def say(text):
        try:
            log.write(text + '\n')
        except OSError:
            pass

    try:
        enable_subreaper()
    except (OSError, AttributeError) as e:
        say('tracking unavailable: %s' % e)
        return 126
    if requested:
        record(args.proof, 'run=%s result=proven pgid=0 rc=143 escaped=0' % args.run)     # nothing was started
        return 143
    try:                                                             # no evidence can be written: start nothing
        record(args.proof, 'run=%s result=starting pgid=0' % args.run)
    except OSError as e:
        say('cannot write the proof record: %s' % e)
        return 126
    child = subprocess.Popen(command, preexec_fn=os.setpgrp)
    pgid = child.pid
    try:
        record(args.proof, 'run=%s result=running pgid=%d' % (args.run, pgid))
    except OSError as e:                                             # keep supervising; no `proven` line means unresolved
        say('cannot update the proof record: %s' % e)

    rc, phase, deadline, proven = None, 0, 0.0, False
    termed, escaped = set(), set()
    while True:
        try:
            while True:
                pid, status = os.waitpid(-1, os.WNOHANG)
                if pid == 0:
                    break
                if pid == child.pid:
                    code = os.waitstatus_to_exitcode(status)
                    rc = code if code >= 0 else 128 - code
        except ChildProcessError:
            proven = True                                            # no child and, as subreaper, therefore no descendant
            break
        table = proc_table()
        live = [p for p in descendants(table) if table[p][2] != b'Z']
        for p in live:
            if table[p][1] != pgid and p not in escaped:
                escaped.add(p)
                say('descendant %d left the migration process group (tracked as a descendant)' % p)
        now = time.monotonic()
        if phase == 0 and (requested or rc is not None):
            phase, deadline = 1, now + args.kill_wait
        elif phase == 1 and now >= deadline:
            phase, deadline = 2, now + 5
            say('group %d ignored SIGTERM; sending SIGKILL to that group only (and to its escaped descendants)' % pgid)
        elif phase == 2 and now >= deadline:
            say('descendants still alive: %s' % ' '.join(map(str, live)))
            break
        if phase:
            sig = signal.SIGTERM if phase == 1 else signal.SIGKILL
            todo = [p for p in live if phase == 2 or p not in termed]
            if any(table[p][1] == pgid for p in todo):               # the group has a live descendant, so the id is still ours
                try:
                    os.killpg(pgid, sig)
                except OSError:
                    pass
            for p in todo:
                if table[p][1] != pgid:
                    send(p, sig)
                termed.add(p)
        time.sleep(0.05)

    record(args.proof, 'run=%s result=%s pgid=%d rc=%s escaped=%d' % (
        args.run, 'proven' if proven else 'unproven', pgid, rc if rc is not None else 'unknown', len(escaped)))
    return (rc if rc is not None else 125) if proven else 125


if __name__ == '__main__':
    sys.exit(main())
