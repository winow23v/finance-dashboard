Analytics consent migration 202612150001 (prepared 2026-12-15, NOT applied)

Purpose: remember, per member, whether usage statistics (Google Analytics) may be collected, so the
question is asked once and the answer follows the account.

Safety: two new tables and two functions only; no existing table, row or policy is changed. RLS on,
restrictive deny for anon/authenticated, service_role via functions, members reach their own row only
through the API (the user id comes from the verified token, never from the request).

Order (each step only after approval):
  1. Backup per ops/supabase runbooks.
  2. Apply supabase/migrations/202612150001_finance_member_analytics_consent.sql.
  3. Run ops/supabase/consent/verify-202612150001.sql.
  4. Deploy the API (routes GET/POST /api/v1/consent/analytics).
  5. Deploy Pages.
Until steps 2-4 are done the screen treats the choice store as unavailable: nothing is collected and
the consent dialog is not shown.
Rollback: deploy the previous Pages and API, then ops/supabase/consent/rollback-202612150001.sql.
