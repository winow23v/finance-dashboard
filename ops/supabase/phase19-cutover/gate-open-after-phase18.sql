-- Approval D (Phase 19 cutover only). ONE transaction: any failed check rolls back every grant. Reopen only after Phase 18 + SEC.
begin;
set local lock_timeout = '3s';
-- 0. Preconditions: Phase 18 and SEC are recorded and the SEC view boundary is in place.
do $$
begin
  if (select count(*) from supabase_migrations.schema_migrations where version in ('202611300001', '202612020001')) <> 2 then
    raise exception 'approval D requires Phase 18 and SEC to be applied';
  end if;
  if not coalesce((select 'security_invoker=true' = any(reloptions) from pg_class where oid = 'public.finance_published_fundamentals'::regclass), false) then
    raise exception 'approval D requires the SEC view boundary';
  end if;
end;
$$;
-- A. Restore the pre-gate ACL (preimage) of the two RPCs that Approval A closed.
grant execute on function public.finance_stage_fundamentals(jsonb) to service_role;
grant execute on function public.finance_review_fundamentals(text, text, text) to service_role;
-- B. New grant, not part of any preimage: Phase 18 creates this RPC closed.
grant execute on function public.finance_store_annual_filing(jsonb) to service_role;
-- C. Verify effective access and that nothing but the owner and service_role (without grant option) holds a privilege.
do $$
declare fn regprocedure;
begin
  foreach fn in array array['public.finance_stage_fundamentals(jsonb)', 'public.finance_review_fundamentals(text,text,text)',
    'public.finance_store_annual_filing(jsonb)']::regprocedure[] loop
    if not has_function_privilege('service_role', fn, 'execute') or has_function_privilege('anon', fn, 'execute')
      or has_function_privilege('authenticated', fn, 'execute')
      or exists (select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where p.oid = fn and a.grantee <> p.proowner and (a.grantee <> 'service_role'::regrole or a.is_grantable)) then
      raise exception 'unexpected ACL on %', fn;
    end if;
  end loop;
end;
$$;
commit;
