\set ON_ERROR_STOP on
-- Run through psql as the PostgreSQL operator, connected to the existing Atelier database.
-- Read-only. No application password, connection URL, or query text is selected.
BEGIN READ ONLY;
SELECT current_database() AS database, pg_get_userbyid(datdba) AS owner
FROM pg_database WHERE datname=current_database();

SELECT CASE WHEN acl.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(acl.grantee) END AS grantee,
       acl.privilege_type, acl.is_grantable
FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) acl
WHERE d.datname=current_database() ORDER BY 1,2;

SELECT usename, application_name, count(*) AS established_sessions
FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend'
GROUP BY 1,2 ORDER BY 1,2;

SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls,
       rolcanlogin, has_database_privilege(oid,current_database(),'CONNECT') AS can_connect
FROM pg_roles WHERE rolcanlogin OR oid IN (SELECT datdba FROM pg_database WHERE datname=current_database())
ORDER BY rolname;

SELECT d.datname AS other_database_with_public_connect
FROM pg_database d WHERE d.datallowconn AND NOT d.datistemplate AND d.datname<>current_database()
AND EXISTS (SELECT 1 FROM aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
  WHERE a.grantee=0 AND a.privilege_type='CONNECT')
ORDER BY 1;
COMMIT;
