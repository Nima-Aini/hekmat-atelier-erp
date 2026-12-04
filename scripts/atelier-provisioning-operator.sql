\set ON_ERROR_STOP on
-- Use only on the dedicated Atelier PostgreSQL cluster after installation review.
-- Required variables: cluster_anchor, operator_role. Does not set a password.
BEGIN;
SELECT set_config('atelier.operator_cluster_anchor', :'cluster_anchor', true),
       set_config('atelier.operator_role', :'operator_role', true);
DO $operator$
DECLARE
  anchor text := current_setting('atelier.operator_cluster_anchor');
  operator_name text := current_setting('atelier.operator_role');
BEGIN
  IF current_database() <> 'postgres' OR anchor !~ '^hekmat_atelier_[a-z0-9_]{1,39}$' OR
     operator_name !~ '^hekmat_provision_[a-z0-9_]{1,24}$' THEN
    RAISE EXCEPTION 'Invalid dedicated Atelier cluster anchor or operator identity';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('hekmat-atelier-operator-bootstrap'));
  IF NOT EXISTS (SELECT 1 FROM pg_database WHERE datname=anchor) THEN
    RAISE EXCEPTION 'The dedicated Atelier cluster anchor is missing';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_database d
    WHERE NOT d.datistemplate AND d.datname <> 'postgres'
      AND (d.datname <> anchor OR EXISTS (SELECT 1 FROM aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
        WHERE a.grantee=0 AND a.privilege_type='CONNECT'))
  ) THEN RAISE EXCEPTION 'Unexpected database or public access on the dedicated cluster'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=operator_name) THEN
    RAISE EXCEPTION 'Operator already exists; no privileges or password will be modified';
  END IF;
  EXECUTE format('CREATE ROLE %I LOGIN CREATEDB CREATEROLE NOSUPERUSER NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 4', operator_name);
END
$operator$;
COMMIT;
