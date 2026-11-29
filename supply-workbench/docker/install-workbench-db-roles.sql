\set ON_ERROR_STOP on
BEGIN;

SELECT
    set_config('supply_setup.migration_role', :'migration_role', true) AS migration_role,
    set_config('supply_setup.runtime_role', :'runtime_role', true) AS runtime_role,
    set_config('supply_setup.backup_role', :'backup_role', true) AS backup_role
\gset

REVOKE CREATE ON SCHEMA public FROM PUBLIC;

DO $check_roles$
DECLARE
    migration_role oid := (SELECT oid FROM pg_roles WHERE rolname = current_setting('supply_setup.migration_role'));
    runtime_role oid := (SELECT oid FROM pg_roles WHERE rolname = current_setting('supply_setup.runtime_role'));
    backup_role oid := (SELECT oid FROM pg_roles WHERE rolname = current_setting('supply_setup.backup_role'));
BEGIN
    IF (SELECT count(*) FROM pg_roles
        WHERE oid IN (migration_role, runtime_role, backup_role)
          AND rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
          AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid)) <> 3 THEN
        RAISE EXCEPTION 'Use three distinct, unprivileged login roles without role memberships';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_database
                   WHERE datname = current_database() AND datdba = migration_role)
       OR NOT EXISTS (SELECT 1 FROM pg_class
                      WHERE oid = to_regclass('public.schema_migrations')
                        AND relowner = migration_role) THEN
        RAISE EXCEPTION 'Run the business migrations as the database owner before granting access';
    END IF;

    IF has_database_privilege(runtime_role, current_database(), 'CREATE')
       OR has_database_privilege(backup_role, current_database(), 'CREATE')
       OR has_schema_privilege(runtime_role, 'public', 'CREATE')
       OR has_schema_privilege(backup_role, 'public', 'CREATE') THEN
        RAISE EXCEPTION 'Runtime and backup roles must lack CREATE on the database and public schema';
    END IF;

    IF EXISTS (SELECT 1 FROM pg_namespace
               WHERE nspname = 'pgboss' AND nspowner <> runtime_role)
       OR EXISTS (SELECT 1 FROM pg_class
                  WHERE relnamespace = to_regnamespace('pgboss') AND relowner <> runtime_role)
       OR EXISTS (SELECT 1 FROM pg_proc
                  WHERE pronamespace = to_regnamespace('pgboss') AND proowner <> runtime_role) THEN
        RAISE EXCEPTION 'Existing pg-boss objects are owned by another role';
    END IF;
END
$check_roles$;

GRANT USAGE ON SCHEMA public TO :"runtime_role", :"backup_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"runtime_role";
REVOKE INSERT, UPDATE, DELETE ON TABLE public.schema_migrations FROM :"runtime_role";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"runtime_role";
GRANT SELECT ON ALL TABLES IN SCHEMA public TO :"backup_role";
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO :"backup_role";

ALTER DEFAULT PRIVILEGES FOR ROLE :"migration_role" IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"runtime_role";
ALTER DEFAULT PRIVILEGES FOR ROLE :"migration_role" IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO :"runtime_role";
ALTER DEFAULT PRIVILEGES FOR ROLE :"migration_role" IN SCHEMA public
    GRANT SELECT ON TABLES TO :"backup_role";
ALTER DEFAULT PRIVILEGES FOR ROLE :"migration_role" IN SCHEMA public
    GRANT SELECT ON SEQUENCES TO :"backup_role";

CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION :"runtime_role";
REVOKE ALL ON SCHEMA pgboss FROM PUBLIC;
GRANT USAGE ON SCHEMA pgboss TO :"backup_role";
GRANT SELECT ON ALL TABLES IN SCHEMA pgboss TO :"backup_role";
GRANT SELECT ON ALL SEQUENCES IN SCHEMA pgboss TO :"backup_role";
ALTER DEFAULT PRIVILEGES FOR ROLE :"runtime_role" IN SCHEMA pgboss
    GRANT SELECT ON TABLES TO :"backup_role";
ALTER DEFAULT PRIVILEGES FOR ROLE :"runtime_role" IN SCHEMA pgboss
    GRANT SELECT ON SEQUENCES TO :"backup_role";

COMMIT;
