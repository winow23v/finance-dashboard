import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { createFinancialStorage, storageSnapshotId } from './financial-storage-provider.mjs'

const day = '2026-11-26'
const clock = () => Date.parse(day + 'T05:00:00Z')
const corpCode = '99900001'
const issue = { symbol: '005930', market: 'KOSPI', isin: 'KR7005930003', shareClass: '보통주', asOf: day }
const issuer = { corpCode, name: 'isolated fixture' }
const account = (id, value, previous = null) => ({
  id, original: { accountId: 'fixture_' + id, name: id }, quality: 'reported', basis: 'annual', currency: 'KRW',
  unit: 'currency-unit', statement: 'CF', current: { status: 'reported', value },
  previous: previous === null ? { status: 'missing', value: null, reason: 'not-provided' } : { status: 'reported', value: previous },
})
const financials = () => ({
  mapping: { issue, issuer, issueAsOf: day, status: 'exact-code', sector: 'non-financial' },
  years: [{
    year: '2025', issuerCorpCode: corpCode, period: 'annual', scope: 'CFS', reportCode: '11011', status: 'available',
    sourceVersion: 1, source: 'isolated-fixture', collectedAt: day + 'T00:00:00Z', fiscalEnd: '2025-12-31',
    receipt: { id: '20260328000001', filedAt: '2026-03-28', amendment: 'as-filed' },
    accounts: [account('operatingCashFlow', '12345678901234567890.12345'), account('propertyPlantEquipmentAcquisitions', '-3', '0'),
      account('intangibleAcquisitions', '2')],
  }],
})
const market = { currency: 'KRW', coverage: { status: 'unverified' }, issues: [] }
const migrationSql = file => readFile(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8')

async function fixtureDatabase(t, beforeMigration) {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz,
      raw_app_meta_data jsonb, is_anonymous boolean not null default false);
    create function auth.jwt() returns jsonb language sql stable as
    $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
    grant usage on schema auth to authenticated, anon;
  `)
  const migrations = new URL('../supabase/migrations/', import.meta.url)
  // These historical storage tests exercise the Phase 17/18 contract. SEC's
  // retired-view contract and managed event triggers require native non-superuser
  // PostgreSQL; ops/supabase/test-security.py covers that migration separately.
  for (const file of (await readdir(migrations)).filter(file => file.endsWith('.sql') && file < '202612020001' && (!beforeMigration || file < beforeMigration)).sort()) {
    await db.exec(await migrationSql(file))
  }
  return db
}

// Phase 18 creates finance_store_annual_filing closed to every API role (production grants it only when writes are reopened).
// TEST ONLY: this grants on the private in-memory database above, after proving the migrations left it closed.
async function allowFilingWrites(db) {
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const { rows } = await db.query(
      "select has_function_privilege($1,'public.finance_store_annual_filing(jsonb)','execute') as allowed", [role])
    assert.equal(rows[0].allowed, false, role + ' must not execute the filing RPC straight after migration')
  }
  await db.exec('grant execute on function public.finance_store_annual_filing(jsonb) to service_role')
}

const asRole = (db, role, callback, claims = {}) => db.transaction(async tx => {
  await tx.exec('set local role ' + role)
  await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)])
  return callback(tx)
})
const stageReport = (db, payload) => asRole(db, 'service_role', async tx =>
  (await tx.query('select public.finance_stage_fundamentals($1) as result', [JSON.stringify(payload)])).rows[0].result)

const review = (db, id, decision = 'publish', reason = null) => asRole(db, 'service_role', tx =>
  tx.query('select public.finance_review_fundamentals($1, $2, $3)', [id, decision, reason]))

test('SQL migration stages an atomic, precision-preserving version and enforces REST database roles', async t => {
  const db = await fixtureDatabase(t)
  const data = financials()
  let payload
  let now = clock()
  const sync = createFinancialStorage({ readFinancials: async () => data, readMarket: async () => market, clock: () => now,
    stage: body => { payload = body; return stageReport(db, body) } })
  const first = await sync(issue.symbol)
  assert.equal(first.status, 'staged')
  data.years[0].collectedAt = day + 'T01:00:00Z'
  assert.deepEqual(await sync(issue.symbol), { snapshotId: first.snapshotId, status: 'unchanged' })
  const amounts = (await db.query(`select account_key, current_amount::text, previous_amount::text
    from public.finance_annual_accounts order by account_key`)).rows
  assert.equal(amounts[1].current_amount, '12345678901234567890.12345')
  assert.equal(amounts[1].previous_amount, null)
  assert.equal(amounts[2].previous_amount, '0')
  assert.equal(payload.snapshot.issuer_market_cap, null)
  assert.equal(payload.snapshot.metrics.fcf.value, '12345678901234567885.12345')

  const id = '00000000-0000-4000-8000-000000000001'
  await db.query(`insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
    values ($1,'fixture@example.test',now(),'{"provider":"google"}')`, [id])
  await db.query("insert into public.finance_members (user_id, email, status) values ($1, 'fixture@example.test', 'approved')", [id])
  const claims = { sub: id, role: 'authenticated', app_metadata: { provider: 'google' } }
  const read = (role = 'authenticated', jwt = claims) => asRole(db, role, tx =>
    tx.query('select * from public.finance_published_fundamentals').then(result => result.rows), jwt)
  assert.deepEqual(await read(), [])
  await assert.rejects(read('anon'), { code: '42501' })
  await assert.rejects(asRole(db, 'authenticated', tx => tx.query('select * from public.finance_annual_accounts'), claims), { code: '42501' })
  await assert.rejects(asRole(db, 'authenticated', tx => tx.query('select public.finance_stage_fundamentals($1)', [JSON.stringify(payload)]), claims), { code: '42501' })
  await review(db, first.snapshotId)
  assert.equal((await read())[0].metrics.fcf.value, '12345678901234567885.12345')
  assert.deepEqual(await read('authenticated', { ...claims, is_anonymous: true }), [])
  assert.deepEqual(await read('authenticated', { ...claims, app_metadata: { provider: 'email' } }), [])
  for (const changes of [
    "email_confirmed_at = null", "is_anonymous = true", "raw_app_meta_data = '{\"provider\":\"email\"}'",
  ]) {
    await db.exec('update auth.users set ' + changes)
    assert.deepEqual(await read(), [])
    await db.exec(`update auth.users set email_confirmed_at = now(), is_anonymous = false,
      raw_app_meta_data = '{"provider":"google"}'`)
  }
  assert.deepEqual(await read('authenticated', { ...claims, role: 'anon' }), [])
  await assert.rejects(read('service_role'), { code: '42501' })
  for (const table of ['issuers', 'instruments', 'annual_filings', 'annual_accounts', 'fundamental_snapshots']) {
    for (const role of ['anon', 'authenticated', 'service_role']) {
      const name = 'public.finance_' + table
      for (const sql of [`insert into ${name} default values`, `delete from ${name}`]) {
        await assert.rejects(asRole(db, role, tx => tx.exec(sql), claims), { code: '42501' })
      }
      const column = { issuers: 'corp_code', instruments: 'symbol', annual_filings: 'receipt_id',
        annual_accounts: 'account_key', fundamental_snapshots: 'publication_state' }[table]
      await assert.rejects(asRole(db, role, tx => tx.exec(`update ${name} set ${column} = ''`), claims), { code: '42501' })
      if (role !== 'service_role') await assert.rejects(asRole(db, role, tx => tx.exec('select * from ' + name), claims), { code: '42501' })
    }
  }
  await assert.rejects(asRole(db, 'authenticated', tx => tx.query(
    "select public.finance_review_fundamentals($1, 'publish')", [first.snapshotId]), claims), { code: '42501' })

  for (const status of ['pending', 'rejected', 'suspended', 'approved']) {
    await db.query('update public.finance_members set status = $1 where user_id = $2', [status, id])
    assert.equal((await read()).length, status === 'approved' ? 1 : 0)
  }

  const invalid = structuredClone(payload)
  invalid.snapshot.snapshot_id = 'a'.repeat(64)
  invalid.reports[0].source_hash = 'a'.repeat(64)
  invalid.reports[0].accounts.push(invalid.reports[0].accounts[0])
  await assert.rejects(stageReport(db, invalid), { code: '23505' })
  assert.equal((await db.query('select count(*)::int as count from public.finance_annual_filings')).rows[0].count, 1)
  assert.equal((await read()).length, 1)
  await assert.rejects(stageReport(db, { ...payload, mode: 'mock' }), { code: '22023' })

  const published = (await read())[0]
  assert.equal(published.metrics.fcf.reportRef.year, 2025)
  assert.equal(published.metrics.fcf.reportRef.receiptId, '20260328000001')
  assert.equal(published.metrics.fcf.sources.financialCollectedAt, day + 'T00:00:00Z')
  assert.equal(published.metrics.fcf.evidence[0].accountId, 'fixture_operatingCashFlow')
  assert.equal(published.metrics.fcf.evidence[0].currency, 'KRW')
  assert.equal(new Date(published.calculated_at).toISOString(), new Date(clock()).toISOString())

  const next = structuredClone(payload)
  next.snapshot.snapshot_id = 'b'.repeat(64)
  next.snapshot.evaluation_date = '2026-11-27'
  next.snapshot.calculated_at = '2026-11-27T05:00:00Z'
  next.snapshot.symbol = '005935'
  Object.assign(next.instrument, { symbol: '005935', isin: 'KR7005931001', share_class: '우선주' })
  await Promise.all([stageReport(db, next), review(db, first.snapshotId)])
  assert.deepEqual((await read()).map(row => row.snapshot_id), [first.snapshotId])
  await assert.rejects(review(db, next.snapshot.snapshot_id, 'publish', 'invalid approval'), { code: '22023' })
  assert.deepEqual((await read()).map(row => row.snapshot_id), [first.snapshotId])
  await Promise.all([review(db, next.snapshot.snapshot_id), review(db, next.snapshot.snapshot_id)])
  assert.deepEqual((await read()).map(row => row.snapshot_id), [next.snapshot.snapshot_id])
  await assert.rejects(review(db, first.snapshotId), { code: '22023' })

  data.years[0] = { ...data.years[0], scope: 'OFS', receipt: { id: '20260402000002', filedAt: '2026-04-02', amendment: 'amended' } }
  now += 86_400_000
  const second = await sync(issue.symbol)
  assert.notEqual(second.snapshotId, first.snapshotId)
  assert.deepEqual(await read(), [])
  await review(db, second.snapshotId)
  assert.deepEqual((await read()).map(row => row.snapshot_id), [second.snapshotId])
  await review(db, second.snapshotId, 'invalidate', 'source verification error')
  assert.deepEqual(await read(), [])
  await assert.rejects(review(db, second.snapshotId), { code: '22023' })
  const stages = (await db.query(`select publication_state from public.finance_fundamental_snapshots
    order by stored_at`)).rows.map(row => row.publication_state)
  assert.deepEqual(stages, ['superseded', 'invalidated', 'invalidated'])
  const scopes = (await db.query('select scope from public.finance_annual_filings order by receipt_id')).rows.map(x => x.scope)
  assert.deepEqual(scopes, ['CFS', 'OFS'])
})

test('storage deduplicates in-flight calls and allows a safe retry after a DB failure', async () => {
  let writes = 0
  const sync = createFinancialStorage({ readFinancials: async () => financials(), readMarket: async () => market, clock,
    stage: async payload => {
      if (++writes === 1) return null
      return { snapshotId: payload.snapshot.snapshot_id, status: writes === 2 ? 'unchanged' : 'superseded' }
    } })
  const pending = sync(issue.symbol)
  assert.equal(sync(issue.symbol), pending)
  assert.throws(() => sync('000660'), { code: 'FINANCIAL_STORAGE_BUSY' })
  await assert.rejects(pending, { code: 'FINANCIAL_STORAGE_UNAVAILABLE' })
  assert.equal((await sync(issue.symbol)).status, 'unchanged')
  assert.equal(writes, 2)
  await assert.rejects(sync(issue.symbol), { statusCode: 409, code: 'FINANCIAL_STORAGE_FILING_SUPERSEDED' })
})

test('evaluation and valuation inputs change the snapshot identity without duplicating filings', async () => {
  const data = financials()
  let now = clock()
  let marketCap = '100000000'
  let last
  const readMarket = async () => ({ ...market, issues: [{ ...issue, tradingDate: day, marketCap }] })
  const sync = createFinancialStorage({ clock: () => now, readFinancials: async () => data, readMarket,
    stage: async payload => {
      last = payload
      return { status: 'staged', snapshotId: payload.snapshot.snapshot_id }
    } })
  async function write() {
    await sync(issue.symbol)
    return structuredClone(last)
  }
  const first = await write()
  assert.equal((await write()).snapshot.snapshot_id, first.snapshot.snapshot_id)
  now += 1000
  data.years[0].collectedAt = day + 'T01:00:00Z'
  const recollected = await write()
  assert.equal(recollected.snapshot.snapshot_id, first.snapshot.snapshot_id)
  assert.notEqual(recollected.snapshot.calculated_at, first.snapshot.calculated_at)

  marketCap = '200000000'
  const repriced = await write()
  assert.notEqual(repriced.snapshot.snapshot_id, first.snapshot.snapshot_id)
  assert.equal(repriced.reports[0].source_hash, first.reports[0].source_hash)
  assert.equal(repriced.snapshot.issuer_market_cap, null)
  assert.equal(repriced.snapshot.metrics.per.value, null)
  assert.equal(repriced.snapshot.metrics.pbr.value, null)
  now += 86_400_000
  const dated = await write()
  assert.notEqual(repriced.snapshot.snapshot_id, dated.snapshot.snapshot_id)
  assert.equal(dated.reports[0].source_hash, first.reports[0].source_hash)

  const identity = { instrument: dated.instrument, snapshot: dated.snapshot,
    versions: dated.reports.map(report => report.source_hash), market: await readMarket() }
  assert.equal(storageSnapshotId(identity), dated.snapshot.snapshot_id)
  assert.notEqual(storageSnapshotId({ ...identity, snapshot: { ...dated.snapshot, formula_version: 'next' } }), dated.snapshot.snapshot_id)
  data.years[0].receipt = { ...data.years[0].receipt, id: '20260401000002', filedAt: '2026-04-01' }
  const amended = await write()
  assert.notEqual(amended.reports[0].source_hash, first.reports[0].source_hash)
  assert.notEqual(amended.snapshot.snapshot_id, dated.snapshot.snapshot_id)
})

test('storage rejects mock and unverified identity and keeps an incomplete latest filing authoritative', async () => {
  const data = financials()
  let payload
  const sync = createFinancialStorage({ readFinancials: async () => data, readMarket: async () => market, clock,
    stage: async body => {
      payload = body
      return { status: 'staged', snapshotId: body.snapshot.snapshot_id }
    } })
  data.mode = 'mock'
  await assert.rejects(sync(issue.symbol), { code: 'FINANCIAL_STORAGE_SOURCE_UNVERIFIED' })
  delete data.mode
  data.mapping.issueAsOf = '2026-11-27'
  await assert.rejects(sync(issue.symbol), { code: 'FINANCIAL_STORAGE_IDENTITY_UNVERIFIED' })
  data.mapping.issueAsOf = day
  data.years[0].issuerCorpCode = '99999999'
  await assert.rejects(sync(issue.symbol), { code: 'FINANCIAL_STORAGE_NO_VERIFIED_FILINGS' })
  data.years[0].issuerCorpCode = corpCode
  const original = structuredClone(data.years[0])
  data.years[0].receipt.filedAt = '2026-11-27'
  await assert.rejects(sync(issue.symbol), { code: 'FINANCIAL_STORAGE_NO_VERIFIED_FILINGS' })
  data.years[0] = original
  data.years.push({ ...structuredClone(original), scope: 'OFS' })
  await assert.rejects(sync(issue.symbol), { code: 'FINANCIAL_STORAGE_NO_VERIFIED_FILINGS' })
  data.years[1] = { ...data.years[1], year: '2024', fiscalEnd: '2024-12-31',
    receipt: { id: '20250328000001', filedAt: '2025-03-28' } }
  data.years[0].accounts.pop()
  await sync(issue.symbol)
  assert.equal(payload.snapshot.metrics.fcf.value, null)
  assert.equal(payload.snapshot.metrics.fcf.reportRef.year, 2025)
  assert.equal(payload.snapshot.metrics.fcf.reportRef.scope, 'CFS')
  assert.equal(payload.reports[0].scope, 'OFS')
})

test('filing-only RPC preserves point-in-time history and shares transactional filing storage', async t => {
  const db = await fixtureDatabase(t)
  let payload
  const sync = createFinancialStorage({
    readFinancials: async () => financials(), readMarket: async () => market, clock,
    stage: async body => {
      payload = body
      return { snapshotId: body.snapshot.snapshot_id, status: 'staged' }
    },
  })
  await sync(issue.symbol)
  const input = { mode: payload.mode, instrument: payload.instrument, report: payload.reports[0] }
  const write = (body, role = 'service_role', claims) => asRole(db, role, async tx =>
    (await tx.query('select public.finance_store_annual_filing($1) as result', [JSON.stringify(body)])).rows[0].result,
  claims)
  await assert.rejects(write(input), { code: '42501' })
  await allowFilingWrites(db)
  const counts = async () => (await db.query(`select
    (select count(*)::int from public.finance_annual_filings) as filings,
    (select count(*)::int from public.finance_annual_accounts) as accounts,
    (select count(*)::int from public.finance_fundamental_snapshots) as snapshots`)).rows[0]
  for (const [role, claims] of [
    ['anon', {}], ['authenticated', {}], ['authenticated', { app_metadata: { role: 'admin' } }],
  ]) await assert.rejects(write(input, role, claims), { code: '42501' })
  const id = '00000000-0000-4000-8000-000000000002'
  await db.query('insert into auth.users(id,email) values ($1,$2)', [id, 'filing-only@example.test'])
  await db.query("insert into public.finance_members (user_id,email,status) values ($1,$2,'approved')",
    [id, 'filing-only@example.test'])
  await assert.rejects(write(input, 'authenticated', { sub: id, role: 'authenticated' }), { code: '42501' })
  await assert.rejects(asRole(db, 'service_role', tx => tx.exec("insert into public.finance_issuers values ('99900002')")),
    { code: '42501' })
  const permissions = (await db.query(`select p.prosecdef, p.proconfig,
    has_function_privilege('service_role',p.oid,'execute') as service,
    has_function_privilege('authenticated',p.oid,'execute') as member
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname='finance_store_annual_filing'`)).rows[0]
  assert.deepEqual(permissions, { prosecdef: true,
    proconfig: ['search_path=""'], service: true, member: false })
  await assert.rejects(asRole(db, 'service_role', tx =>
    tx.query('select public.finance_invalidate_evaluations($1)', [corpCode])), { code: '42501' })

  const attempts = await Promise.all(Array.from({ length: 5 }, () => write(input)))
  assert.deepEqual(attempts.map(result => result.status).sort(),
    ['stored', 'unchanged', 'unchanged', 'unchanged', 'unchanged'])
  assert.deepEqual(await counts(), { filings: 1, accounts: 3, snapshots: 0 })
  const historical = await stageReport(db, payload)
  await review(db, historical.snapshotId)
  const onCorrection = structuredClone(payload)
  onCorrection.snapshot.snapshot_id = 'b'.repeat(64)
  onCorrection.snapshot.evaluation_date = '2026-11-27'
  onCorrection.snapshot.calculated_at = '2026-11-27T05:00:00Z'
  await stageReport(db, onCorrection)

  const modified = structuredClone(input)
  modified.report.source_hash = 'c'.repeat(64)
  await assert.rejects(write(modified), { code: '23505' })
  const correction = structuredClone(input)
  Object.assign(correction.report, {
    receipt_id: '20261127000001', filed_at: '2026-11-27', collected_at: '2026-11-27T05:00:00Z',
    source_hash: 'd'.repeat(64),
  })
  const invalid = structuredClone(correction)
  invalid.report.accounts.push(invalid.report.accounts[0])
  await assert.rejects(write(invalid), { code: '23505' })
  assert.deepEqual(await counts(), { filings: 1, accounts: 3, snapshots: 2 })
  assert.equal((await write(correction)).status, 'stored')
  assert.equal((await write(correction)).status, 'unchanged')
  assert.deepEqual(await counts(), { filings: 2, accounts: 6, snapshots: 2 })
  const states = async () => (await db.query(`select publication_state from public.finance_fundamental_snapshots
    order by evaluation_date`)).rows.map(row => row.publication_state)
  assert.deepEqual(await states(), ['published', 'invalidated'])
  await assert.rejects(review(db, onCorrection.snapshot.snapshot_id), { code: '22023' })

  modified.report.collected_at = '2026-11-28T05:00:00Z'
  assert.equal((await write(modified)).status, 'stored')
  assert.equal((await write(input)).status, 'unchanged')
  assert.deepEqual(await counts(), { filings: 3, accounts: 9, snapshots: 2 })
  assert.deepEqual(await states(), ['published', 'invalidated'])
})

test('migration reconciles pre-existing stale publications and keeps earlier evaluations', async t => {
  const migration = '202611300001_finance_filing_only.sql'
  const db = await fixtureDatabase(t, migration)
  let payload
  await createFinancialStorage({
    readFinancials: async () => financials(), readMarket: async () => market, clock,
    stage: async body => {
      payload = body
      return stageReport(db, body)
    },
  })(issue.symbol)
  const latest = structuredClone(payload)
  latest.snapshot.snapshot_id = 'b'.repeat(64)
  latest.snapshot.evaluation_date = '2026-11-28'
  latest.snapshot.calculated_at = '2026-11-28T05:00:00Z'
  await stageReport(db, latest)
  await review(db, latest.snapshot.snapshot_id)

  // The legacy check ignored a changed digest under the same receipt.
  await db.query(`insert into public.finance_annual_filings
    select corp_code,business_year,report_code,scope,receipt_id,$1,source_version,$2,fiscal_end,filed_at,provenance
    from public.finance_annual_filings`, ['e'.repeat(64), '2026-11-27T05:00:00Z'])
  const states = async () => (await db.query(`select publication_state
    from public.finance_fundamental_snapshots order by evaluation_date`)).rows.map(row => row.publication_state)
  assert.deepEqual(await states(), ['staged', 'published'])
  await db.exec(await migrationSql(migration))
  await allowFilingWrites(db)
  assert.deepEqual(await states(), ['staged', 'invalidated'])
  await assert.rejects(review(db, latest.snapshot.snapshot_id, 'restore-historical'), { code: '22023' })
  await review(db, payload.snapshot.snapshot_id, 'invalidate', 'operator override')
  await assert.rejects(review(db, payload.snapshot.snapshot_id, 'restore-historical'), { code: '22023' })
  assert.equal((await db.query('select count(*)::int as n from public.finance_annual_filings')).rows[0].n, 2)

  const correction = { mode: payload.mode, instrument: payload.instrument, report: {
    ...payload.reports[0], receipt_id: '20261129000001', filed_at: '2026-11-29',
    source_hash: 'f'.repeat(64), collected_at: '2026-11-29T05:00:00Z',
  } }
  await asRole(db, 'service_role', tx =>
    tx.query('select public.finance_store_annual_filing($1)', [JSON.stringify(correction)]))
  // Recreate the legacy automatic state for the earlier snapshot. A manual
  // override requires an operator decision and is never changed by migration.
  await db.query(`update public.finance_fundamental_snapshots
    set invalidation_reason = 'superseding-filing' where snapshot_id = $1`, [payload.snapshot.snapshot_id])
  await assert.rejects(review(db, payload.snapshot.snapshot_id, 'restore-historical'), { code: '22023' })
  await assert.rejects(review(db, payload.snapshot.snapshot_id), { code: '22023' })
  // Even an automatic invalidation cannot bypass a later evaluation's
  // publication order when the historical content is observed again.
  await db.query(`update public.finance_fundamental_snapshots
    set filing_invalidated = true, invalidation_reason = 'superseding-filing-as-of' where snapshot_id = $1`,
  [payload.snapshot.snapshot_id])
  assert.equal((await stageReport(db, payload)).status, 'superseded')
  assert.deepEqual(await states(), ['invalidated', 'invalidated'])
  assert.equal((await db.query("select count(*)::int as n from public.finance_fundamental_snapshots where publication_state = 'published'")).rows[0].n, 0)

  const corrected = structuredClone(payload)
  corrected.reports = [correction.report]
  corrected.snapshot.snapshot_id = 'c'.repeat(64)
  corrected.snapshot.evaluation_date = '2026-11-29'
  corrected.snapshot.calculated_at = '2026-11-29T06:00:00Z'
  corrected.snapshot.source_observed_at = correction.report.collected_at
  for (const metric of Object.values(corrected.snapshot.metrics)) {
    if (!metric.reportRef) continue
    Object.assign(metric.reportRef, { receiptId: correction.report.receipt_id, sourceHash: correction.report.source_hash })
    Object.assign(metric.receipt, { id: correction.report.receipt_id, filedAt: correction.report.filed_at })
  }
  assert.equal((await stageReport(db, corrected)).status, 'staged')
  await review(db, corrected.snapshot.snapshot_id)
  assert.deepEqual(await states(), ['invalidated', 'invalidated', 'published'])
})

test('a returning filing digest restores eligibility without duplicating accounts or ranking normalization changes', async t => {
  const db = await fixtureDatabase(t)
  await allowFilingWrites(db)
  let payload
  await createFinancialStorage({
    readFinancials: async () => financials(), readMarket: async () => market,
    clock: () => Date.parse(day + 'T09:00:00Z'),
    stage: async body => { payload = body; return stageReport(db, body) },
  })(issue.symbol)
  await review(db, payload.snapshot.snapshot_id)
  const store = report => asRole(db, 'service_role', async tx => (await tx.query(
    'select public.finance_store_annual_filing($1) as result',
    [JSON.stringify({ mode: payload.mode, instrument: payload.instrument, report })])).rows[0].result)
  const digestA = payload.reports[0]
  const snapshotState = async (id = payload.snapshot.snapshot_id) => (await db.query(
    'select publication_state from public.finance_fundamental_snapshots where snapshot_id = $1', [id])).rows[0]?.publication_state
  const renormalized = { ...digestA, source_version: 2, source_hash: 'a'.repeat(64), collected_at: day + 'T02:00:00Z' }
  assert.equal((await store(renormalized)).status, 'stored')
  assert.equal(await snapshotState(), 'published')
  const digestB = { ...digestA, source_hash: 'b'.repeat(64), collected_at: day + 'T03:00:00Z' }
  assert.equal((await store(digestB)).status, 'stored')
  assert.equal(await snapshotState(), 'invalidated')
  const stale = structuredClone(payload)
  stale.snapshot.snapshot_id = 'c'.repeat(64)
  assert.equal((await stageReport(db, stale)).status, 'superseded')
  assert.equal(await snapshotState(stale.snapshot.snapshot_id), undefined)
  const mixed = structuredClone(stale)
  mixed.reports.push({ ...digestA, business_year: 2024, source_hash: 'e'.repeat(64) })
  assert.equal((await stageReport(db, mixed)).status, 'superseded')
  assert.equal(await snapshotState(mixed.snapshot.snapshot_id), undefined)
  const replacement = structuredClone(payload)
  replacement.reports = [digestB]
  replacement.snapshot.snapshot_id = 'b'.repeat(64)
  replacement.snapshot.source_observed_at = digestB.collected_at
  for (const metric of Object.values(replacement.snapshot.metrics)) {
    if (metric.reportRef) metric.reportRef.sourceHash = digestB.source_hash
  }
  await stageReport(db, replacement)
  await review(db, replacement.snapshot.snapshot_id)
  assert.equal(await snapshotState(replacement.snapshot.snapshot_id), 'published')
  const newerReplacement = structuredClone(replacement)
  newerReplacement.snapshot.snapshot_id = 'd'.repeat(64)
  await stageReport(db, newerReplacement)
  await review(db, newerReplacement.snapshot.snapshot_id)
  assert.equal(await snapshotState(replacement.snapshot.snapshot_id), 'superseded')
  const digestAReturns = { ...digestA, collected_at: day + 'T04:00:00Z' }
  assert.equal((await store(digestAReturns)).status, 'unchanged')
  assert.equal((await store(digestAReturns)).status, 'unchanged')
  assert.equal(await snapshotState(), 'invalidated')
  assert.equal((await stageReport(db, payload)).status, 'staged')
  assert.equal(await snapshotState(), 'staged')
  await review(db, payload.snapshot.snapshot_id)
  assert.equal(await snapshotState(), 'published')
  assert.equal(await snapshotState(newerReplacement.snapshot.snapshot_id), 'invalidated')
  await review(db, newerReplacement.snapshot.snapshot_id, 'invalidate', 'superseding-filing')
  assert.equal((await db.query('select invalidation_reason from public.finance_fundamental_snapshots where snapshot_id = $1',
    [newerReplacement.snapshot.snapshot_id])).rows[0].invalidation_reason, 'superseding-filing')
  await store({ ...digestB, collected_at: day + 'T05:00:00Z' })
  assert.equal((await stageReport(db, newerReplacement)).status, 'unchanged')
  assert.equal(await snapshotState(newerReplacement.snapshot.snapshot_id), 'invalidated')
  const counts = (await db.query(`select
    (select count(*)::int from public.finance_annual_filings) as filings,
    (select count(*)::int from public.finance_annual_accounts) as accounts,
    (select count(*)::int from public.finance_annual_filing_observations) as observations`)).rows[0]
  assert.deepEqual(counts, { filings: 4, accounts: 12, observations: 6 })
})

test('filing-only ingestion invalidates an evaluation missing the latest published year', async t => {
  const db = await fixtureDatabase(t)
  await allowFilingWrites(db)
  const data = financials()
  const report = data.years[0]
  let payload
  data.years = [{ ...report, year: '2024', fiscalEnd: '2024-12-31',
    receipt: { id: '20250328000001', filedAt: '2025-03-28' } }]
  const sync = createFinancialStorage({
    readFinancials: async () => data, readMarket: async () => market, clock,
    stage: async body => { payload = body; return stageReport(db, body) },
  })
  const old = await sync(issue.symbol)
  await review(db, old.snapshotId)
  const oldPayload = payload
  data.years = [report]
  await createFinancialStorage({
    readFinancials: async () => data, readMarket: async () => market, clock,
    stage: async body => { payload = body; return { snapshotId: body.snapshot.snapshot_id, status: 'staged' } },
  })(issue.symbol)
  await asRole(db, 'service_role', tx => tx.query('select public.finance_store_annual_filing($1)', [
    JSON.stringify({ mode: payload.mode, instrument: payload.instrument, report: payload.reports[0] }),
  ]))
  assert.deepEqual((await db.query('select publication_state, filing_invalidated from public.finance_fundamental_snapshots')).rows,
    [{ publication_state: 'invalidated', filing_invalidated: true }])
  assert.equal((await stageReport(db, oldPayload)).status, 'superseded')
})

test('a revision confirmed within a newer normalization invalidates an older format evaluation', async t => {
  const db = await fixtureDatabase(t)
  await allowFilingWrites(db)
  let payload
  const saved = await createFinancialStorage({
    readFinancials: async () => financials(), readMarket: async () => market, clock,
    stage: async body => { payload = body; return stageReport(db, body) },
  })(issue.symbol)
  await review(db, saved.snapshotId)
  const store = report => asRole(db, 'service_role', tx => tx.query('select public.finance_store_annual_filing($1)', [
    JSON.stringify({ mode: payload.mode, instrument: payload.instrument, report }),
  ]))
  const state = async () => (await db.query('select publication_state from public.finance_fundamental_snapshots')).rows[0].publication_state
  const format2 = { ...payload.reports[0], source_version: 2, source_hash: 'a'.repeat(64), collected_at: day + 'T01:00:00Z' }
  await store(format2)
  assert.equal(await state(), 'published')
  await store({ ...format2, source_hash: 'b'.repeat(64), collected_at: day + 'T02:00:00Z' })
  assert.equal(await state(), 'invalidated')
  await store({ ...format2, collected_at: day + 'T03:00:00Z' })
  assert.equal((await stageReport(db, payload)).status, 'staged')
  await review(db, saved.snapshotId)
  assert.equal(await state(), 'published')
})

test('migration keeps a published snapshot when legacy observations tie', async t => {
  const migration = '202611300001_finance_filing_only.sql'
  const db = await fixtureDatabase(t, migration)
  let payload
  const saved = await createFinancialStorage({
    readFinancials: async () => financials(), readMarket: async () => market, clock,
    stage: body => { payload = body; return stageReport(db, body) },
  })(issue.symbol)
  await review(db, saved.snapshotId)
  await db.query(`insert into public.finance_annual_filings
    select corp_code,business_year,report_code,scope,receipt_id,$1,source_version,collected_at,fiscal_end,filed_at,provenance
    from public.finance_annual_filings`, ['f'.repeat(64)])
  await db.exec(await migrationSql(migration))
  const state = (await db.query('select publication_state from public.finance_fundamental_snapshots')).rows[0].publication_state
  assert.equal(state, 'published')
  assert.equal((await stageReport(db, payload)).status, 'unchanged')
})

test('a legacy filing insert is reconciled when its transaction commits', async t => {
  const db = await fixtureDatabase(t)
  const saved = await createFinancialStorage({
    readFinancials: async () => financials(), readMarket: async () => market, clock,
    stage: body => stageReport(db, body),
  })(issue.symbol)
  await review(db, saved.snapshotId)
  await db.transaction(async tx => {
    await tx.query(`insert into public.finance_annual_filings
      select corp_code,business_year,report_code,scope,receipt_id,$1,source_version,$2,fiscal_end,filed_at,provenance
      from public.finance_annual_filings`, ['b'.repeat(64), day + 'T03:00:00Z'])
    assert.equal((await tx.query('select publication_state from public.finance_fundamental_snapshots')).rows[0].publication_state, 'published')
  })
  assert.equal((await db.query('select publication_state from public.finance_fundamental_snapshots')).rows[0].publication_state, 'invalidated')
})

test('same-receipt consolidated evidence supersedes only the affected separate-statement evaluation', async t => {
  const db = await fixtureDatabase(t)
  await allowFilingWrites(db)
  const data = financials()
  data.years[0].scope = 'OFS'
  let payload
  const saved = await createFinancialStorage({
    readFinancials: async () => data, readMarket: async () => market, clock,
    stage: async body => { payload = body; return stageReport(db, body) },
  })(issue.symbol)
  await review(db, saved.snapshotId)
  const consolidated = { ...payload.reports[0], scope: 'CFS', source_hash: 'a'.repeat(64), collected_at: day + 'T02:00:00Z' }
  await asRole(db, 'service_role', tx => tx.query('select public.finance_store_annual_filing($1)', [
    JSON.stringify({ mode: payload.mode, instrument: payload.instrument, report: consolidated }),
  ]))
  assert.equal((await db.query('select publication_state from public.finance_fundamental_snapshots')).rows[0].publication_state, 'invalidated')
  assert.equal((await stageReport(db, payload)).status, 'superseded')
})
