-- Cutover precondition: stop admitting calls to the legacy stage/review RPCs
-- and drain their existing transactions before applying this migration. The
-- legacy RPC body can otherwise apply its non-point-in-time invalidation
-- rule after this transaction unlocks. Resume writes only after commit.
begin;

lock table public.finance_issuers, public.finance_instruments, public.finance_annual_filings,
  public.finance_annual_accounts in share row exclusive mode nowait;
lock table public.finance_fundamental_snapshots in access exclusive mode nowait;

-- PostgreSQL stores this constant default in metadata. Existing manual
-- invalidations remain false regardless of the operator's reason text.
alter table public.finance_fundamental_snapshots
  add column filing_invalidated boolean not null default false;

-- Store observations separately so a previously seen digest can become
-- current again without duplicating the filing or its accounts.
create table public.finance_annual_filing_observations (
  corp_code text not null,
  business_year integer not null,
  report_code text not null,
  scope text not null,
  receipt_id text not null,
  source_hash text not null,
  source_version integer not null,
  observed_at timestamptz not null,
  primary key (corp_code, business_year, report_code, scope, receipt_id, source_version, observed_at, source_hash),
  foreign key (corp_code, business_year, report_code, scope, receipt_id, source_hash)
    references public.finance_annual_filings
);
alter table public.finance_annual_filing_observations enable row level security;
revoke all on public.finance_annual_filing_observations from public, anon, authenticated, service_role;

-- Install the insert trigger before backfilling. Its table DDL lock serializes
-- the backfill with old writers, including calls still using the old RPC body.
create function public.finance_record_initial_filing_observation()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  insert into public.finance_annual_filing_observations
    values (new.corp_code, new.business_year, new.report_code, new.scope, new.receipt_id,
      new.source_hash, new.source_version, new.collected_at)
    on conflict do nothing;
  return new;
end;
$$;
revoke all on function public.finance_record_initial_filing_observation()
  from public, anon, authenticated, service_role;
create trigger finance_record_initial_filing_observation
after insert on public.finance_annual_filings
for each row execute function public.finance_record_initial_filing_observation();

insert into public.finance_annual_filing_observations
select corp_code, business_year, report_code, scope, receipt_id, source_hash, source_version, collected_at
from public.finance_annual_filings;

-- Snapshot eligibility uses the KST evaluation date. Financial releases after
-- that date cannot change the validity of a historical evaluation.
create function public.finance_has_newer_filing(issuer text, refs jsonb, evaluation_day date)
returns boolean language sql stable security invoker set search_path = ''
as $$
  select exists (
    select 1 from jsonb_to_recordset(refs) as r(year integer, scope text, "filedAt" date,
      "receiptId" text, "sourceHash" text)
    left join public.finance_annual_filings referenced on referenced.corp_code = issuer
      and referenced.business_year = r.year and referenced.report_code = '11011'
      and referenced.scope = r.scope and referenced.receipt_id = r."receiptId"
      and referenced.source_hash = r."sourceHash"
    where exists (
      select 1 from public.finance_annual_filings f
      where f.corp_code = issuer and f.business_year = r.year and f.filed_at <= evaluation_day
        and (f.filed_at, f.receipt_id) > (r."filedAt", r."receiptId")
    ) or (r.scope = 'OFS' and exists (
      select 1 from public.finance_annual_filing_observations o
      where o.corp_code = issuer and o.business_year = r.year and o.report_code = '11011'
        and o.scope = 'CFS' and o.receipt_id = r."receiptId"
        and o.observed_at < ((evaluation_day + 1)::timestamp at time zone 'Asia/Seoul')
    )) or (referenced.corp_code is not null and exists (
        -- A conflicting legacy timestamp is not evidence of supersession.
        -- Compare only within one format. In newer formats the earliest
        -- observation is the baseline, so reverting to it clears the change.
        with observations as (
          select o.source_version, o.observed_at,
            min(o.source_hash) as source_hash
          from public.finance_annual_filing_observations o
          where (o.corp_code, o.business_year, o.report_code, o.scope, o.receipt_id)
            = (referenced.corp_code, referenced.business_year, referenced.report_code,
               referenced.scope, referenced.receipt_id)
            and o.source_version >= referenced.source_version
            and o.observed_at < ((evaluation_day + 1)::timestamp at time zone 'Asia/Seoul')
          group by o.source_version, o.observed_at
          having count(*) = 1
        ), sequence as (
          select o.*, lag(o.source_hash) over (partition by o.source_version order by o.observed_at) as previous_hash
          from observations o
        ), boundaries as (
          select distinct on (o.source_version) o.source_version, o.observed_at, o.source_hash,
            first_value(o.source_hash) over (partition by o.source_version order by o.observed_at) as initial_hash
          from sequence o
          where o.previous_hash is distinct from o.source_hash
          order by o.source_version, o.observed_at desc
        ), reference_time as (
          -- Prefer confirmed observations. If the reference exists only in
          -- a legacy tie, use that time as a lower bound, not as a revision.
          select coalesce(min(o.observed_at) filter (where confirmed.observed_at is not null), min(o.observed_at)) as first_seen,
            coalesce(max(o.observed_at) filter (where confirmed.observed_at is not null), max(o.observed_at)) as last_seen
          from public.finance_annual_filing_observations o
          left join observations confirmed on confirmed.source_version = o.source_version
            and confirmed.observed_at = o.observed_at
          where (o.corp_code, o.business_year, o.report_code, o.scope, o.receipt_id, o.source_version, o.source_hash)
            = (referenced.corp_code, referenced.business_year, referenced.report_code, referenced.scope,
               referenced.receipt_id, referenced.source_version, referenced.source_hash)
            and o.observed_at < ((evaluation_day + 1)::timestamp at time zone 'Asia/Seoul')
        )
        select 1 from boundaries o cross join reference_time rtime
        where (o.source_version = referenced.source_version and o.source_hash <> r."sourceHash"
            and o.observed_at > rtime.last_seen)
          or (o.source_version > referenced.source_version and o.observed_at > rtime.first_seen
            and o.source_hash <> coalesce((
              select baseline.source_hash from observations baseline
              where baseline.source_version = o.source_version and baseline.observed_at <= rtime.first_seen
              order by baseline.observed_at desc limit 1
            ), o.initial_hash))
      ))
  ) or exists (
    select 1 from public.finance_annual_filings f
    where f.corp_code = issuer and f.filed_at <= evaluation_day
      and f.business_year > (select max(r.year) from jsonb_to_recordset(refs) as r(year integer))
  );
$$;
revoke all on function public.finance_has_newer_filing(text, jsonb, date) from public, anon, authenticated, service_role;

create function public.finance_invalidate_evaluations(issuer text)
returns void language sql security invoker set search_path = ''
as $$
  update public.finance_fundamental_snapshots s
  set publication_state = 'invalidated', invalidated_at = clock_timestamp(),
      invalidation_reason = 'superseding-filing-as-of', filing_invalidated = true
  where s.corp_code = issuer and s.publication_state in ('staged', 'published')
    and public.finance_has_newer_filing(s.corp_code, s.report_versions, s.evaluation_date);
$$;
revoke all on function public.finance_invalidate_evaluations(text) from public, anon, authenticated, service_role;

-- A write already executing the old RPC body can run after DDL unlocks.
-- Reconcile when its transaction commits, including snapshots inserted after
-- the initial observation trigger fired.
create function public.finance_reconcile_filing_observation()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform public.finance_invalidate_evaluations(new.corp_code);
  return null;
end;
$$;
revoke all on function public.finance_reconcile_filing_observation()
  from public, anon, authenticated, service_role;
create constraint trigger finance_reconcile_filing_observation
after insert on public.finance_annual_filing_observations
deferrable initially deferred
-- Always enqueue the deferred safety check, including RPC writes. Session
-- settings are caller-controlled and must never suppress integrity checks.
for each row
execute function public.finance_reconcile_filing_observation();

create function public.finance_store_instrument(instrument public.finance_instruments)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  insert into public.finance_issuers values (instrument.corp_code) on conflict do nothing;
  insert into public.finance_instruments select instrument.* on conflict do nothing;
  if not exists (select 1 from public.finance_instruments i
      where (i.market, i.symbol, i.as_of, i.corp_code, i.isin, i.share_class)
        = (instrument.market, instrument.symbol, instrument.as_of, instrument.corp_code, instrument.isin, instrument.share_class)) then
    raise exception 'conflicting instrument identity' using errcode = '23514';
  end if;
end;
$$;
revoke all on function public.finance_store_instrument(public.finance_instruments)
  from public, anon, authenticated, service_role;

-- Both public RPCs hold the same per-issuer transaction lock before invoking this.
create function public.finance_store_reports(issuer text, reports jsonb, as_of date, observed_by timestamptz)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  filing public.finance_annual_filings;
  report jsonb;
  refs jsonb := '[]'::jsonb;
begin
  for report in select value from jsonb_array_elements(reports) loop
    filing := jsonb_populate_record(null::public.finance_annual_filings, report);
    if filing.corp_code is distinct from issuer
      or filing.filed_at is null or filing.filed_at > as_of
      or filing.collected_at > observed_by
      or to_char(filing.filed_at, 'YYYYMMDD') is distinct from left(filing.receipt_id, 8)
      or exists (select 1 from jsonb_array_elements(refs) as ref
        where (ref->>'year')::integer = filing.business_year)
      or jsonb_typeof(report->'accounts') is distinct from 'array'
      or jsonb_array_length(report->'accounts') not between 1 and 100 then
      raise exception 'invalid financial report envelope' using errcode = '22023';
    end if;
    refs := refs || jsonb_build_object('year', filing.business_year, 'scope', filing.scope,
      'receiptId', filing.receipt_id, 'filedAt', filing.filed_at, 'sourceHash', filing.source_hash);
    if exists (
      select 1 from public.finance_annual_filings f
      where (f.corp_code, f.business_year, f.report_code, f.scope, f.receipt_id, f.source_hash)
        = (filing.corp_code, filing.business_year, filing.report_code, filing.scope, filing.receipt_id, filing.source_hash)
        and f.source_version <> filing.source_version
    ) or (
      not exists (
        select 1 from public.finance_annual_filing_observations o
        where (o.corp_code, o.business_year, o.report_code, o.scope, o.receipt_id, o.source_version, o.observed_at, o.source_hash)
          = (filing.corp_code, filing.business_year, filing.report_code, filing.scope,
             filing.receipt_id, filing.source_version, filing.collected_at, filing.source_hash)
      ) and exists (
        select 1 from public.finance_annual_filing_observations o
        where (o.corp_code, o.business_year, o.report_code, o.scope, o.receipt_id, o.source_version, o.observed_at)
          = (filing.corp_code, filing.business_year, filing.report_code, filing.scope,
             filing.receipt_id, filing.source_version, filing.collected_at)
      )
    ) then
      raise exception 'conflicting financial observations' using errcode = '23505';
    end if;
    insert into public.finance_annual_filings select filing.* on conflict do nothing;
    if found then
      insert into public.finance_annual_accounts
      select filing.corp_code, filing.business_year, filing.report_code, filing.scope, filing.receipt_id, filing.source_hash,
        a.account_key, a.current_amount, a.previous_amount, a.currency, a.unit, a.evidence
      from jsonb_to_recordset(report->'accounts') as a(account_key text, current_amount numeric,
        previous_amount numeric, currency text, unit text, evidence jsonb);
    end if;
    insert into public.finance_annual_filing_observations
      values (filing.corp_code, filing.business_year, filing.report_code, filing.scope,
        filing.receipt_id, filing.source_hash, filing.source_version, filing.collected_at)
      on conflict do nothing;
  end loop;
  return refs;
end;
$$;
revoke all on function public.finance_store_reports(text, jsonb, date, timestamptz)
  from public, anon, authenticated, service_role;

create function public.finance_store_annual_filing(payload jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  instrument public.finance_instruments;
  report jsonb := payload->'report';
  observed_by timestamptz := statement_timestamp();
  today date := (observed_by at time zone 'Asia/Seoul')::date;
  already_stored boolean;
  refs jsonb;
begin
  instrument := jsonb_populate_record(null::public.finance_instruments, payload->'instrument');
  if payload->>'mode' is distinct from 'observed' or instrument.corp_code is null
    or instrument.as_of is null or instrument.as_of > today
    or jsonb_typeof(report) is distinct from 'object' then
    raise exception 'invalid financial filing envelope' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(instrument.corp_code, 0));
  select exists (
    select 1 from public.finance_annual_filings f
    where f.corp_code = instrument.corp_code and f.business_year = (report->>'business_year')::integer
      and f.report_code = report->>'report_code' and f.scope = report->>'scope'
      and f.receipt_id = report->>'receipt_id' and f.source_hash = report->>'source_hash'
  ) into already_stored;
  perform public.finance_store_instrument(instrument);
  refs := public.finance_store_reports(instrument.corp_code, jsonb_build_array(report), today, observed_by);
  perform public.finance_invalidate_evaluations(instrument.corp_code);
  return jsonb_build_object('status', case when already_stored then 'unchanged' else 'stored' end,
    'report', refs->0);
end;
$$;
revoke all on function public.finance_store_annual_filing(jsonb) from public, anon, authenticated, service_role;

-- Restaging and publishing use the same ordering rule. Historical rows
-- remain available for audit without becoming candidates for current results.
create function public.finance_has_publication_successor(target public.finance_fundamental_snapshots)
returns boolean language sql stable security invoker set search_path = ''
as $$
  select exists (select 1 from public.finance_fundamental_snapshots s where s.corp_code = target.corp_code
      and s.published_at is not null
      and not (s.evaluation_date = target.evaluation_date
        and (s.filing_invalidated or s.publication_state = 'superseded')
        and public.finance_has_newer_filing(s.corp_code, s.report_versions, s.evaluation_date))
      and (s.evaluation_date, s.source_observed_at, s.stored_at, s.snapshot_id)
        > (target.evaluation_date, target.source_observed_at, target.stored_at, target.snapshot_id));
$$;
revoke all on function public.finance_has_publication_successor(public.finance_fundamental_snapshots)
  from public, anon, authenticated, service_role;

create or replace function public.finance_stage_fundamentals(payload jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  header public.finance_fundamental_snapshots;
  instrument public.finance_instruments;
  refs jsonb;
begin
  header := jsonb_populate_record(null::public.finance_fundamental_snapshots, payload->'snapshot');
  instrument := jsonb_populate_record(null::public.finance_instruments, payload->'instrument');
  if payload->>'mode' is distinct from 'observed' or header.corp_code is null
    or header.corp_code is distinct from instrument.corp_code or header.market is distinct from instrument.market
    or header.symbol is distinct from instrument.symbol or header.issue_as_of is distinct from instrument.as_of
    or header.evaluation_date > (statement_timestamp() at time zone 'Asia/Seoul')::date
    or (header.calculated_at at time zone 'Asia/Seoul')::date is distinct from header.evaluation_date
    or header.source_observed_at > header.calculated_at
    or jsonb_typeof(payload->'reports') is distinct from 'array'
    or jsonb_array_length(payload->'reports') not between 1 and 3 then
    raise exception 'invalid financial storage envelope' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(header.corp_code, 0));
  perform public.finance_store_instrument(instrument);
  refs := public.finance_store_reports(header.corp_code, payload->'reports', header.evaluation_date, header.calculated_at);
  if exists (
    select 1 from jsonb_each(header.metrics) as m(id, metric)
    where m.metric->>'formulaVersion' is distinct from header.formula_version
      or (m.metric->'reportRef' <> 'null'::jsonb and not exists (
        select 1 from jsonb_array_elements(refs) as ref
        where ref - 'filedAt' = m.metric->'reportRef'
      ))
      or (m.metric #>> '{receipt,id}' is distinct from m.metric #>> '{reportRef,receiptId}')
  ) then
    raise exception 'financial metric has inconsistent provenance' using errcode = '22023';
  end if;
  if public.finance_has_newer_filing(header.corp_code, refs, header.evaluation_date) then
    perform public.finance_invalidate_evaluations(header.corp_code);
    return jsonb_build_object('snapshotId', header.snapshot_id, 'status', 'superseded');
  end if;
  if exists (select 1 from public.finance_fundamental_snapshots s where s.snapshot_id = header.snapshot_id) then
    perform public.finance_invalidate_evaluations(header.corp_code);
    update public.finance_fundamental_snapshots s
      set publication_state = 'staged', invalidated_at = null, invalidation_reason = null, filing_invalidated = false
      where s.snapshot_id = header.snapshot_id and s.corp_code = header.corp_code
        and (s.filing_invalidated or (s.publication_state = 'superseded' and not exists (
          select 1 from public.finance_fundamental_snapshots current_snapshot
          where current_snapshot.corp_code = s.corp_code
            and current_snapshot.evaluation_date >= s.evaluation_date
            and current_snapshot.publication_state = 'published'
        ))) and s.report_versions = refs
        and not public.finance_has_newer_filing(s.corp_code, s.report_versions, s.evaluation_date)
        and not public.finance_has_publication_successor(s);
    if found then
      return jsonb_build_object('snapshotId', header.snapshot_id, 'status', 'staged');
    end if;
    if exists (
      select 1 from public.finance_fundamental_snapshots s
      where s.snapshot_id = header.snapshot_id and s.corp_code = header.corp_code
        and s.publication_state = 'invalidated'
        and s.filing_invalidated
    ) then
      return jsonb_build_object('snapshotId', header.snapshot_id, 'status', 'superseded');
    end if;
    return jsonb_build_object('snapshotId', header.snapshot_id, 'status', 'unchanged');
  end if;
  insert into public.finance_fundamental_snapshots
    (snapshot_id, corp_code, issuer_name, market, symbol, issue_as_of, evaluation_date, source_observed_at, calculated_at,
     formula_version, coverage, sector, report_versions, metrics, issuer_market_cap)
  values (header.snapshot_id, header.corp_code, header.issuer_name, header.market, header.symbol, header.issue_as_of,
    header.evaluation_date, header.source_observed_at, header.calculated_at, header.formula_version, header.coverage,
    header.sector, refs, header.metrics, header.issuer_market_cap);
  perform public.finance_invalidate_evaluations(header.corp_code);
  return jsonb_build_object('snapshotId', header.snapshot_id, 'status', 'staged');
end;
$$;

create or replace function public.finance_review_fundamentals(target_id text, decision text, reason text default null)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  target public.finance_fundamental_snapshots;
begin
  select * into strict target from public.finance_fundamental_snapshots where snapshot_id = target_id;
  perform pg_advisory_xact_lock(hashtextextended(target.corp_code, 0));
  select * into strict target from public.finance_fundamental_snapshots where snapshot_id = target_id;

  if decision = 'invalidate' and length(btrim(reason)) between 1 and 200 then
    if target.publication_state <> 'invalidated'
      or target.filing_invalidated then
      update public.finance_fundamental_snapshots
        set publication_state = 'invalidated', invalidated_at = clock_timestamp(), invalidation_reason = reason, filing_invalidated = false
        where snapshot_id = target_id;
    end if;
    return 'invalidated';
  end if;

  if decision is distinct from 'publish' or reason is not null then
    raise exception 'invalid financial publication decision' using errcode = '22023';
  end if;
  if target.publication_state = 'published' then return 'published'; end if;
  if target.filing_invalidated
    or public.finance_has_newer_filing(target.corp_code, target.report_versions, target.evaluation_date) then
    raise exception 'financial evaluation requires revalidation against current filing evidence' using errcode = '22023';
  end if;
  if target.publication_state <> 'staged' or public.finance_has_publication_successor(target) then
    raise exception 'financial snapshot is not eligible for publication' using errcode = '22023';
  end if;

  update public.finance_fundamental_snapshots set publication_state = 'superseded'
    where corp_code = target.corp_code and publication_state = 'published';
  update public.finance_fundamental_snapshots set publication_state = 'published', published_at = clock_timestamp()
    where snapshot_id = target_id;
  return 'published';
end;
$$;
-- Reconcile snapshots staged before the point-in-time rule was installed.
-- Keep historical rows and their metrics, including already superseded rows.
update public.finance_fundamental_snapshots s
set publication_state = 'invalidated', invalidated_at = clock_timestamp(),
    invalidation_reason = 'superseding-filing-as-of', filing_invalidated = true
where s.publication_state in ('staged', 'published')
  and public.finance_has_newer_filing(s.corp_code, s.report_versions, s.evaluation_date);

-- finance_store_annual_filing must be closed to every API role when this transaction commits; EXECUTE is granted
-- separately when writes are reopened. has_function_privilege covers direct, PUBLIC, default and inherited grants.
do $$
begin
  if exists (select 1 from unnest(array['anon', 'authenticated', 'service_role']) as api(name)
    where has_function_privilege(api.name, 'public.finance_store_annual_filing(jsonb)', 'execute')) then
    raise exception 'finance_store_annual_filing must not be executable by API roles' using errcode = '55000';
  end if;
end;
$$;

commit;
