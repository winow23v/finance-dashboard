-- Read-only: exact ACL + effective access for the write RPCs.
select p.oid::regprocedure as fn, p.proacl::text,
  has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('finance_stage_fundamentals','finance_review_fundamentals','finance_store_annual_filing','finance_read_watchlist')
order by 1;
