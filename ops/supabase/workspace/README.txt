Workspace migration 202612100001 (prepared 2026-12-10, NOT applied)

Purpose: cross-device sync of the personal watchlist workspace (groups, order, notes). Today the
workspace is stored per account in the browser (localStorage key finance.workspace.<userId>) with
JSON export/import. Nothing in production depends on this migration.

Safety: new table and three functions only; finance_member_watchlist rows and existing policies are
not changed. RLS on, restrictive deny for anon/authenticated, service_role via functions only,
document size <= 256 KiB, optimistic concurrency by revision.

Apply (only after approval, outside FINANCE_STORAGE_SYNC / Phase 18-3 which stay as they are):
  1. Backup per ops/supabase runbooks.
  2. Apply supabase/migrations/202612100001_finance_member_workspace.sql.
  3. Run ops/supabase/workspace/verify-202612100001.sql.
  4. Server/client sync routes are a follow-up change (not in this branch).
Rollback: ops/supabase/workspace/rollback-202612100001.sql (export rows first if any exist).
