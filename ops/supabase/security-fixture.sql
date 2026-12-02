-- Local native PostgreSQL bootstrap only; never run against a hosted project.
create role postgres nosuperuser inherit createrole createdb replication bypassrls login;
create role anon nosuperuser nobypassrls;
create role authenticated nosuperuser nobypassrls;
create role service_role nosuperuser bypassrls;
create role authenticator nosuperuser noinherit login;
grant anon, authenticated, service_role to authenticator with inherit false;
grant anon, authenticated, service_role to postgres;
grant all on schema public to postgres;
grant usage on schema public to anon, authenticated, service_role;
create schema auth;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz,
  raw_app_meta_data jsonb, is_anonymous boolean not null default false);
alter table auth.users enable row level security;
grant usage on schema auth to anon, authenticated, service_role, postgres;
grant select, references, insert, update on auth.users to postgres;
create function auth.jwt() returns jsonb language sql stable as
$$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
-- The real event function is appended below from the reviewed schema backup.

CREATE FUNCTION public.rls_auto_enable() RETURNS event_trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  cmd record;
  tbl name;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        SELECT c.relname INTO tbl FROM pg_catalog.pg_class c WHERE c.oid = cmd.objid;
        EXECUTE format('alter table if exists %I.%I enable row level security', cmd.schema_name, tbl);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$$;


ALTER FUNCTION public.rls_auto_enable() OWNER TO postgres;
CREATE EVENT TRIGGER ensure_rls ON ddl_command_end WHEN TAG IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO') EXECUTE FUNCTION public.rls_auto_enable();
-- Local bootstrap only: stock PG requires a superuser for event ownership,
-- whereas Supabase provisions this managed owner. Restore production flags
-- before any migration or runtime check; never grant this during rehearsal.
ALTER ROLE postgres SUPERUSER;
ALTER EVENT TRIGGER ensure_rls OWNER TO postgres;
ALTER ROLE postgres NOSUPERUSER;
