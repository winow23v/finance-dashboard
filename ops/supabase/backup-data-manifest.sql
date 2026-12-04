-- Backup/restore evidence only. Does not replace or rerun effective-access.sql.
-- Run inside the SAME exported snapshot transaction as the production dump.
-- Repeat against the isolated restored database BEFORE applying any migration.
-- Output contains relation names, counts and SHA-256 digests, never row values.
-- Source and destination must use the same PostgreSQL major version.
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
\pset fieldsep |
set local timezone = 'UTC';
set local datestyle = 'ISO, YMD';
set local extra_float_digits = 3;
set local bytea_output = 'hex';
set local statement_timeout = '120s';

-- Include ALL auth tables to preserve identities, MFA/session relationships,
-- all finance tables, and migration history. Never select decrypted secrets.
-- A timeout or permission error is a failed verification, not an empty table.
-- string_agg requires memory proportional to 64 bytes per row plus overhead;
-- for a large auth history use an independently reviewed streaming comparison.
select format(
  'select %L, count(*), encode(sha256(convert_to(coalesce(string_agg(row_hash, '''' order by row_hash collate "C"), ''''), ''UTF8'')), ''hex'') from (select encode(sha256(convert_to(to_jsonb(t)::text, ''UTF8'')), ''hex'') as row_hash from %I.%I t) row_hashes;',
  n.nspname || '.' || c.relname, n.nspname, c.relname
)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p') and not c.relispartition
  and (n.nspname in ('auth', 'supabase_migrations')
    or (n.nspname = 'public' and left(c.relname, 8) = 'finance_'))
order by n.nspname collate "C", c.relname collate "C"
\gexec
