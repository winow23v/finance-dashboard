import os
import re
import json
import time
import fcntl
import sqlite3
import urllib.request
import urllib.error

from pathlib import Path
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parent
DB = Path(os.environ.get("OCIMON_QUEUE_DIR") or ROOT) / "notifications.db"
BACKOFF = ROOT / "ntfy_backoff.json"


def read_backoff():
    if not BACKOFF.exists():
        return {"failures": 0, "next_retry": 0}

    return json.loads(BACKOFF.read_text())


def save_backoff(failures, delay):
    temp = BACKOFF.with_suffix(".tmp")

    temp.write_text(json.dumps({
        "failures": failures,
        "next_retry": time.time() + delay
    }))

    os.chmod(temp, 0o600)
    os.replace(temp, BACKOFF)


def main():
    os.umask(0o007 if os.environ.get("OCIMON_QUEUE_DIR") else 0o077)

    topic = os.environ.get("NTFY_TOPIC", "").strip()

    if not re.fullmatch(r"oci-arm-[a-f0-9]{32}", topic):
        print("NTFY: CONFIG_INVALID")
        return

    if not DB.exists():
        print("NTFY: NO_PENDING_MESSAGES")
        return

    with (ROOT / "ntfy.lock").open("a") as lock:

        try:
            fcntl.flock(
                lock,
                fcntl.LOCK_EX | fcntl.LOCK_NB
            )
        except BlockingIOError:
            print("NTFY: ALREADY_RUNNING")
            return

        backoff = read_backoff()

        if time.time() < backoff["next_retry"]:
            print("NTFY: BACKOFF_ACTIVE")
            return

        with sqlite3.connect(DB, timeout=5) as db:
            rows = db.execute("""
                SELECT id, message
                FROM notifications
                WHERE status = 'PENDING'
                ORDER BY id
                LIMIT 3
            """).fetchall()

        if not rows:
            print("NTFY: NO_PENDING_MESSAGES")
            return

        for row_id, message in rows:

            with sqlite3.connect(DB, timeout=5) as db:
                db.execute("""
                    UPDATE notifications
                    SET attempts = attempts + 1
                    WHERE id = ?
                """, (row_id,))

            request = urllib.request.Request(
                f"https://ntfy.sh/{topic}",
                data=message.encode("utf-8"),
                headers={
                    "Title": "OCI ARM Monitor",
                    "Priority": "4",
                    "Content-Type": "text/plain; charset=utf-8"
                },
                method="POST"
            )

            try:
                with urllib.request.urlopen(
                    request, timeout=15
                ) as response:

                    result = json.loads(response.read())

                    if response.status != 200:
                        raise RuntimeError("API_REJECTED")

                    if not result.get("id"):
                        raise RuntimeError("INVALID_RESPONSE")

                with sqlite3.connect(DB, timeout=5) as db:
                    db.execute("""
                        UPDATE notifications
                        SET status = 'SENT',
                            sent_at = ?
                        WHERE id = ?
                    """, (
                        datetime.now(timezone.utc).isoformat(),
                        row_id
                    ))

                save_backoff(0, 0)
                backoff = read_backoff()

                print("NTFY: SENT", row_id)

            except urllib.error.HTTPError as e:

                failures = backoff["failures"] + 1
                delay = min(3600, 60 * 2 ** min(failures, 6))

                retry_after = e.headers.get("Retry-After", "")

                if retry_after.isdigit():
                    delay = max(delay, int(retry_after))

                save_backoff(failures, delay)

                print("NTFY: HTTP_ERROR", e.code)
                print("NTFY: RETRY_SECONDS", delay)
                break

            except Exception as e:

                failures = backoff["failures"] + 1
                delay = min(3600, 60 * 2 ** min(failures, 6))

                save_backoff(failures, delay)

                print("NTFY: DELIVERY_FAILED", type(e).__name__)
                print("NTFY: RETRY_SECONDS", delay)
                break


if __name__ == "__main__":
    main()
