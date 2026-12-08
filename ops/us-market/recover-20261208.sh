#!/usr/bin/env bash
# One-off recovery of the nine US symbols blocked on 2026-12-08. Run on the Oracle VPS with sudo.
#   recover-20261208.sh rehearse SHA   backup, then recover a disposable copy only (SHA must be staged)
#   recover-20261208.sh apply SHA      select SHA and recover the symbols that passed the rehearsal
#   recover-20261208.sh restore DIR    put back the data and release saved in a backup directory
set -euo pipefail
umask 027

S=${US_STATE:-/var/lib/finance-us-market}
B=${US_BASE:-/opt/finance-us-market}
TIMER=finance-us-market.timer
SERVICE=finance-us-market.service
USER_=finance-us-collector
GROUP=finance-us-market
SYMBOLS=(AAPL MSFT NVDA GOOGL AMZN DELL V BRK-B SCHD)
WORK=$S/ops-20261208
mode=${1:-}
arg=${2:-}
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

die() { printf 'STOP: %s\n' "$*" >&2; exit 1; }
prop() { systemctl show --no-pager --property="$2" --value "$1"; }

stop_timer() {
  systemctl stop "$TIMER"
  for _ in $(seq 180); do
    case $(prop "$SERVICE" ActiveState) in inactive|failed) return ;; esac
    sleep 10
  done
  die 'collector service is still running; nothing was changed'
}

py() { PYTHONDONTWRITEBYTECODE=1 "$B/releases/$SHA/venv/bin/python" "$@"; }
collector() {
  runuser -u "$USER_" -- env XDG_CACHE_HOME="$S" PYTHONDONTWRITEBYTECODE=1 \
    "$B/releases/$SHA/venv/bin/python" "$B/releases/$SHA/collect_us.py" "$@"
}
manifest() { (cd "$1" && find . -type f ! -name .collect.lock -print0 | sort -z | xargs -0r sha256sum); }

backup() {
  local dir=$1
  mkdir -p "$dir"
  cp -a "$S/data" "$dir/data"
  cp -a "$S/queue" "$dir/queue"
  manifest "$S/data" > "$dir/data.sha256"
  diff <(manifest "$dir/data") "$dir/data.sha256" >/dev/null || die 'backup differs from the source'
  diff <(cd "$S/data" && find . -printf '%p %u:%g %m\n' | sort) \
       <(cd "$dir/data" && find . -printf '%p %u:%g %m\n' | sort) >/dev/null || die 'backup ownership differs'
  readlink "$B/current" > "$dir/previous"
  { prop "$TIMER" UnitFileState; prop "$TIMER" ActiveState; prop "$SERVICE" ActiveState; } > "$dir/units"
  printf 'backup %s: %s files, %s, previous %s, timer %s\n' "$dir" "$(wc -l < "$dir/data.sha256")" \
    "$(du -sh "$dir/data" | cut -f1)" "$(cat "$dir/previous")" "$(paste -sd/ "$dir/units")"
}

# Recover one symbol at a time, leaving the latest session to the regular timer run so that one
# unpublished close cannot hold back the older gaps.
recover() {
  local cache=$1 log=$2 symbol dates rc
  shift 2
  for symbol in "$@"; do
    dates=$(collector --cache "$cache" --plan --symbols="$symbol" | py -c '
import json, sys
plan = json.load(sys.stdin)
item = plan["targets"][0]
print(item["status"], ",".join(d for d in item["dates"] if d != plan["targetDate"]) or "-", plan["targetDate"])')
    read -r status dates target <<< "$dates"
    printf -- '--- %s plan: %s dates=%s target=%s\n' "$symbol" "$status" "$dates" "$target" | tee -a "$log"
    [[ $dates != - ]] || continue
    rc=0
    collector --cache "$cache" --apply --symbols="$symbol" --dates="$dates" 2>&1 | tee -a "$log" || rc=$?
    [[ $rc != 75 ]] || { echo 'rate limited: remaining symbols not requested' | tee -a "$log"; return; }
  done
}

compare() {
  py - "$B/releases/$SHA" "$1" "$2" "$3" "${SYMBOLS[@]}" <<'PY'
import json, math, pathlib, sys
release, before, after, passed, *symbols = sys.argv[1:]
sys.path.insert(0, release)
import exchange_calendars as xcals
import pandas as pd
import collect_us as c

calendar = xcals.get_calendar("XNYS")
now = pd.Timestamp.now(tz="UTC")
target = c.completed_session(now - pd.Timedelta(minutes=20), calendar)
ok, bad = [], []
print("symbol  verdict  last(before>after)  bars(before>after)  added  revised  missing  backup")
for symbol in symbols:
    try:
        old = c.read_json(c.path_for(pathlib.Path(before), symbol))
        new = c.read_json(c.path_for(pathlib.Path(after), symbol))
        c.snapshot_pair(new, symbol, calendar, now)
        problems, added, revised = [], [], set()
        for basis in ("raw", "adjusted"):
            a = {row["tradingDate"]: row for row in old["snapshot"][basis]}
            rows = new["snapshot"][basis]
            dates = [row["tradingDate"] for row in rows]
            z = dict(zip(dates, rows))
            if dates != sorted(set(dates)):
                problems.append("date-order")
            if set(a) - set(z):
                problems.append("bars-removed")
            added = sorted(set(z) - set(a))
            for day in set(a) & set(z):
                x, y = a[day], z[day]
                if x == y:
                    continue
                revised.add(day)
                if x["volume"] != y["volume"] or not math.isclose(x["close"], y["close"], rel_tol=1e-4):
                    problems.append("close-or-volume-changed " + day)
                if any(abs(y[k] / x[k] - 1) > c.REVISION_LIMIT + 1e-4 for k in ("open", "high", "low")):
                    problems.append("revision-too-large " + day)
        if len(revised) > c.REVISION_MAX_BARS:
            problems.append("too-many-revisions")
        dates = pd.DatetimeIndex([row["tradingDate"] for row in new["snapshot"]["raw"]])
        gaps = [c.iso(d) for d in calendar.sessions_in_range(dates[0], target) if d not in dates]
        archive = new.get("barRevision", {}).get("originalRecord", "-") if revised else "-"
        if revised and not (pathlib.Path(after) / archive).is_file():
            problems.append("no-original-backup")
        verdict = ("FAIL" if problems else "PASS" if not gaps else
                   "PENDING" if gaps == [c.iso(target)] else "PARTIAL" if added else "HELD")
        print(symbol, verdict, f'{old["snapshot"]["tradingDate"]}>{new["snapshot"]["tradingDate"]}',
              f'{len(old["snapshot"]["raw"])}>{len(new["snapshot"]["raw"])}', ",".join(added) or "-",
              ",".join(sorted(revised)) or "-", ",".join(gaps) or "-", archive, *problems)
    except Exception as error:
        verdict = "FAIL"
        print(symbol, verdict, type(error).__name__, error)
    if verdict == "FAIL":
        bad.append(symbol)
    elif verdict != "HELD":
        ok.append(symbol)
pathlib.Path(passed).write_text(" ".join(ok))
sys.exit(1 if bad else 0)
PY
}

[[ $mode == rehearse || $mode == apply || $mode == restore ]] || die 'use rehearse SHA | apply SHA | restore DIR'
[[ $EUID == 0 || -n ${US_STATE:-} ]] || die 'run with sudo'

if [[ $mode == restore ]]; then
  [[ -f $arg/data.sha256 && -f $arg/previous ]] || die 'not a backup directory'
  stop_timer
  failed=$S/data.failed-$(date -u +%Y%m%dT%H%M%SZ)
  mv "$S/data" "$failed"
  cp -a "$arg/data" "$S/data"
  diff <(manifest "$S/data") "$arg/data.sha256" >/dev/null || die "restore differs; timer left stopped, failed data in $failed"
  previous=$(cat "$arg/previous")
  bash "$here/install.sh" select "${previous#releases/}"
  [[ $(sed -n 2p "$arg/units") != active ]] || systemctl start "$TIMER"
  echo "restored from $arg; failed data kept in $failed"
  exit
fi

SHA=$arg
[[ $SHA =~ ^[a-f0-9]{40}$ && -f $B/releases/$SHA/.ready ]] || die 'stage this SHA first'
mkdir -p "$WORK"
chown "$USER_:$GROUP" "$WORK"
chmod 0750 "$WORK"
run=$WORK/$mode-$(date -u +%Y%m%dT%H%M%SZ)
[[ ! -e $run ]] || die "$run already exists"
timer_was=$(prop "$TIMER" ActiveState)
writing=0
finish() {
  local rc=$?
  trap - EXIT
  if ((writing)); then
    printf 'STOP: production data may be partly changed. Timer left stopped on purpose.\nRestore: sudo bash %s restore %s\n' \
      "$here/recover-20261208.sh" "$run" >&2
  elif [[ $timer_was == active ]]; then
    systemctl start "$TIMER" || echo "WARNING: start $TIMER by hand" >&2
  fi
  exit "$rc"
}
trap finish EXIT

if [[ $mode == rehearse ]]; then
  stop_timer
  backup "$run"
  # The timer is only paused for the copy.
  [[ $timer_was != active ]] || systemctl start "$TIMER"
  cp -a "$run/data" "$run/rehearsal"
  chmod 0750 "$run"
  chgrp "$GROUP" "$run"
  recover "$run/rehearsal" "$run/log" "${SYMBOLS[@]}"
  if compare "$run/data" "$run/rehearsal" "$run/passed"; then
    printf '%s %s\n' "$SHA" "$(cat "$run/passed")" > "$WORK/rehearsal.ok"
    echo "REHEARSAL OK. To apply: sudo bash $here/recover-20261208.sh apply $SHA"
  else
    rm -f "$WORK/rehearsal.ok"
    die "rehearsal integrity check failed; production untouched (log $run/log)"
  fi
else
  [[ -f $WORK/rehearsal.ok ]] || die 'run a successful rehearsal first'
  read -r tested symbols < "$WORK/rehearsal.ok"
  [[ $tested == "$SHA" && -n $symbols ]] || die 'no symbol passed the rehearsal for this SHA'
  read -ra targets <<< "$symbols"
  stop_timer
  backup "$run"
  bash "$here/install.sh" select "$SHA"
  writing=1
  recover "$S/data" "$run/log" "${targets[@]}"
  compare "$run/data" "$S/data" "$run/passed" || die 'integrity check failed'
  # Symbols outside the recovery list must be byte-identical.
  changed=$(diff <(cd "$run/data" && sha256sum indices/*.json stocks/*.json) \
                 <(cd "$S/data" && sha256sum indices/*.json stocks/*.json) | awk '/^[<>]/ {print $3}' | sort -u) || :
  for file in $changed; do
    name=$(basename "$file" .json)
    [[ " $symbols " == *" $name "* ]] || die "unexpected change in $file"
  done
  writing=0
  echo "APPLY OK. Backup: $run   active: $(readlink "$B/current")"
  # Starting the timer may run the regular collection at once, which picks up the latest session.
  [[ $timer_was != active ]] || systemctl start "$TIMER"
  systemctl list-timers --no-pager "$TIMER"
fi
