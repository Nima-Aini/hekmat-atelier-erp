\set ON_ERROR_STOP on
-- Required psql variables: legacy_db, keep_roles (JSON array of reviewed role names).
-- This script is intentionally not called by deployment or the web application.
BEGIN;
SELECT set_config('atelier.reviewed_database', :'legacy_db', true),
       set_config('atelier.reviewed_connect_roles', :'keep_roles', true);
DO $bootstrap$
DECLARE
  target name := current_setting('atelier.reviewed_database');
  keep jsonb := current_setting('atelier.reviewed_connect_roles')::jsonb;
  entry text;
  owner_oid oid;
  before_public boolean;
BEGIN
  IF target <> current_database() OR target IN ('postgres','template0','template1') THEN
    RAISE EXCEPTION 'Connect to the exact reviewed Atelier database';
  END IF;
  IF jsonb_typeof(keep) IS DISTINCT FROM 'array' OR jsonb_array_length(keep) = 0 THEN
    RAISE EXCEPTION 'Provide the reviewed runtime, backup, restore and maintenance role list';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('hekmat-atelier-connect-bootstrap'), hashtext(target));
  SELECT datdba, EXISTS (
    SELECT 1 FROM aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
    WHERE a.grantee=0 AND a.privilege_type='CONNECT'
  ) INTO STRICT owner_oid, before_public FROM pg_database d WHERE datname=target;
  IF EXISTS (
    SELECT 1 FROM pg_stat_activity s JOIN pg_roles r ON r.rolname=s.usename
    WHERE s.datname=target AND s.backend_type='client backend' AND NOT r.rolsuper
      AND r.oid<>owner_oid AND NOT (keep ? s.usename)
  ) THEN RAISE EXCEPTION 'An active client is missing from the reviewed role list'; END IF;

  FOR entry IN SELECT jsonb_array_elements_text(keep) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=entry) THEN
      RAISE EXCEPTION 'The reviewed list names a role that does not exist';
    END IF;
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', target, entry);
  END LOOP;
  EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', target);
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(keep) k(role_name)
    WHERE NOT has_database_privilege(k.role_name,target,'CONNECT')
  ) THEN RAISE EXCEPTION 'A reviewed role lost CONNECT; transaction is rolled back'; END IF;
  IF before_public THEN
    RAISE NOTICE 'Rollback to the previous access policy: %', format('GRANT CONNECT ON DATABASE %I TO PUBLIC;', target);
  END IF;
END
$bootstrap$;
COMMIT;
