#!/usr/bin/env bash
set -euo pipefail

# Only the disposable PostgreSQL service used by the restore-drill workflow.
if [[ "${CI:-}" != true || "${ALLOW_TEST_DATABASE:-}" != true ||
      "${POSTGRES_ADMIN_URL:-}" != postgresql://atelier_drill:atelier_drill@127.0.0.1:5432/postgres ]]; then
  echo "Atelier grant drill requires the disposable restore CI service." >&2
  exit 1
fi
psql "$POSTGRES_ADMIN_URL" -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE atelier_acl_runtime LOGIN;
CREATE ROLE atelier_acl_backup LOGIN;
CREATE ROLE atelier_acl_other LOGIN;
CREATE DATABASE atelier_acl_target;
CREATE DATABASE atelier_acl_neighbor;
GRANT CONNECT ON DATABASE atelier_acl_target TO atelier_acl_backup;
SQL
target="${POSTGRES_ADMIN_URL%/postgres}/atelier_acl_target"
psql "$target" -X -v legacy_db=atelier_acl_target -v keep_roles='["atelier_acl_runtime","atelier_acl_backup"]' -f scripts/atelier-legacy-connect-bootstrap.sql
psql "$target" -X -v ON_ERROR_STOP=1 <<'SQL'
DO $verify$
BEGIN
  IF NOT has_database_privilege('atelier_acl_runtime','atelier_acl_target','CONNECT') OR
     NOT has_database_privilege('atelier_acl_backup','atelier_acl_target','CONNECT') OR
     has_database_privilege('atelier_acl_other','atelier_acl_target','CONNECT') OR
     NOT has_database_privilege('atelier_acl_other','atelier_acl_neighbor','CONNECT') THEN
    RAISE EXCEPTION 'Scoped Atelier connect policy differs from the reviewed policy';
  END IF;
END
$verify$;
SQL
# Repeat without changing permissions outside the target or duplicating grants.
psql "$target" -X -v legacy_db=atelier_acl_target -v keep_roles='["atelier_acl_runtime","atelier_acl_backup"]' -f scripts/atelier-legacy-connect-bootstrap.sql
