Portfolio migration 202612160001 (prepared 2026-12-15, NOT applied)

Purpose: keep each member's real and practice ledgers in the database, with virtual top-ups instead
of a browser-stored seed amount. Browser records are not imported.

Safety: three new tables and eight functions only; no existing table, row or policy is changed. RLS on,
restrictive deny for anon/authenticated, service_role via functions, members reach their own accounts
only through the API (the user id comes from the verified token, never from the request).

Order (each step only after approval):
  1. Backup per ops/supabase runbooks.
  2. Apply supabase/migrations/202612160001_finance_portfolio.sql.
  3. Run ops/supabase/portfolio/verify-202612160001.sql.
  4. Deploy the API (routes under /api/v1/portfolio). The old Pages build does not call them.
  5. Deploy Pages. Only after it reads the accounts successfully does it remove the old browser keys.
Until steps 2-4 are done a new Pages build shows "portfolio unavailable" and removes nothing.
Rollback: deploy the previous Pages and API, then ops/supabase/portfolio/rollback-202612160001.sql.
Browser keys already removed by the new Pages build are not restored by a rollback.
