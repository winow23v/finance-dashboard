-- Read-only; counts only, no query text or client identifiers recorded.
select count(*) as other_sessions_in_open_transaction
from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and xact_start is not null and backend_type='client backend';
select count(*) as sessions_waiting_or_locking_finance_tables
from pg_locks l join pg_class c on c.oid=l.relation join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname like 'finance\_%' and l.pid<>pg_backend_pid();
