import os
import sqlite3
from pathlib import Path
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parent


def queue_dir(root=ROOT):
    """Shared queue directory when OCIMON_QUEUE_DIR is set (account separation); otherwise the old location."""
    shared = os.environ.get('OCIMON_QUEUE_DIR')
    return Path(shared) if shared else Path(root)


def queue_umask():
    return 0o007 if os.environ.get('OCIMON_QUEUE_DIR') else 0o077

def enqueue(event_key, message, root=ROOT):
    os.umask(queue_umask())
    path = queue_dir(root) / "notifications.db"

    with sqlite3.connect(path, timeout=5) as db:
        if os.environ.get('OCIMON_QUEUE_DIR'):
            # sqlite creates files 0644 & ~umask: without this the other accounts could read but not write.
            try:
                os.chmod(path, 0o660)
            except PermissionError:
                pass  # not the owner; the owner already set it
        db.execute("""
            CREATE TABLE IF NOT EXISTS notifications (
                id INTEGER PRIMARY KEY,
                event_key TEXT UNIQUE NOT NULL,
                message TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'PENDING',
                created_at TEXT NOT NULL,
                sent_at TEXT,
                attempts INTEGER NOT NULL DEFAULT 0
            )
        """)

        result = db.execute("""
            INSERT OR IGNORE INTO notifications
            (event_key, message, created_at)
            VALUES (?, ?, ?)
        """, (
            event_key,
            message,
            datetime.now(timezone.utc).isoformat()
        ))

        return result.rowcount == 1

def pending(root=ROOT):
    path = queue_dir(root) / "notifications.db"

    if not path.exists():
        return []

    with sqlite3.connect(path, timeout=5) as db:
        return db.execute("""
            SELECT id, event_key, message
            FROM notifications
            WHERE status = 'PENDING'
            ORDER BY id
        """).fetchall()

if __name__ == "__main__":
    rows = pending()
    print("PENDING_NOTIFICATIONS:", len(rows))

    for row in rows:
        print(row)

    print("TELEGRAM_REQUEST: NOT_SENT")
