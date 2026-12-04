-- Read-only; counts only (role/state), no query text or client identifiers.
-- Usage: psql -v revoke_ts="'<timestamptz from revoke step>'" -f drain-after-revoke.sql
select coalesce(usename,'?') as role, state, count(*) as txns_started_before_revoke
from pg_stat_activity
where datname = current_database() and backend_type = 'client backend' and pid <> pg_backend_pid()
  and xact_start is not null and xact_start < :'revoke_ts'::timestamptz
group by 1, 2 order by 1, 2;
select count(*) as total_pre_revoke_open_txns
from pg_stat_activity
where datname = current_database() and backend_type = 'client backend' and pid <> pg_backend_pid()
  and xact_start is not null and xact_start < :'revoke_ts'::timestamptz;
