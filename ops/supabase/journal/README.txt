Journal migration 202612190001 (prepared 2026-12-15, NOT applied)
Adds one table (finance_journal_entries) and four functions. No existing table, row, policy or function is changed.
RLS on, restrictive deny for anon/authenticated, service_role via functions only; the member id always comes from the verified token.
Order (each step only after approval): 1. backup  2. apply the migration  3. run verify-202612190001.sql
 4. deploy the API (routes /api/v1/journal)  5. deploy Pages. A Pages build without the API shows the journal as unavailable.
Rollback: previous Pages and API, then rollback-202612190001.sql (drops the journal table and its entries).
