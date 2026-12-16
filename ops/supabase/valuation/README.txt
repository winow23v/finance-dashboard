Daily valuation migration 202612200001 (prepared 2026-12-16, NOT applied)
Adds one table (finance_account_valuations) and three functions. No existing table, row, policy or function is changed.
RLS on, restrictive deny for anon/authenticated, service_role via functions only; the member id always comes from the verified token.

Order (each step only after approval):
 1. backup
 2. apply the migration, then run verify-202612200001.sql
 3. deploy the API (route /api/v1/performance/valuations; the job stays off)
 4. deploy Pages. Without the migration or the job the scorecard shows that no daily record exists yet.
 5. enable the job: set FINANCE_DAILY_VALUATION=1 in the API environment and restart the API. Stop it by unsetting the variable.

The job runs inside the API process every 30 minutes. A weekday D is valued from D+1 08:00 KST with KRX closes, the
collected US daily closes and the ECB reference rate. Pending and partial days are retried for 14 days; a completed day
is recalculated only when a trade on or before that day changes. Log line: {"event":"valuation-run", ...} (counts only).

Rollback: unset the variable, previous Pages and API, then rollback-202612200001.sql (drops the table and its rows).
