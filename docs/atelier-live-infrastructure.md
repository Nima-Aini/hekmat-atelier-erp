# Atelier staging infrastructure
## Existing database grants
Use the existing PostgreSQL operator account for the read-only inventory. Connect to the exact Atelier database you intend to review. Run:

```bash
psql --dbname "$ATELIER_LEGACY_DATABASE" --file scripts/atelier-legacy-connect-preflight.sql
```

Compare the inventory with the running Atelier service connection, backup configuration, restore and maintenance services and out-of-hours jobs. Inactive clients cannot be inferred from active sessions. Review other databases that grant implicit CONNECT as well. If a freshly created tenant role could connect to an unrelated application, stop and use a separate PostgreSQL cluster. Do not repair unrelated database ACLs.

After recording the original direct grants and verifying the complete allowlist, use the same PostgreSQL operator with authority to grant CONNECT on the exact Atelier database. Supply the reviewed list of roles as a JSON array in `ATELIER_LEGACY_KEEP_ROLES_JSON`. There are no passwords in these inputs.

```bash
psql --dbname "$ATELIER_LEGACY_DATABASE" --set=ON_ERROR_STOP=1 \
  --set=legacy_db="$ATELIER_LEGACY_DATABASE" --set=keep_roles="$ATELIER_LEGACY_KEEP_ROLES_JSON" \
  --file scripts/atelier-legacy-connect-bootstrap.sql
```

The transaction adds explicit CONNECT for the reviewed roles and revokes only PUBLIC CONNECT on the current database. It refuses to revoke while an unreviewed client role is connected. Test fresh connections from every reviewed service afterward. The script prints the rollback command when PUBLIC CONNECT existed. If rolling back, first stop isolated tenant runtimes and disable their logins, then restore the original PUBLIC policy and remove only the explicit grants that this operation added, as recorded in the inventory.

Never attach database-creation or role-creation privileges to the web role. Those privileges are cluster-wide, so a separate PostgreSQL cluster is the isolation boundary if shared-cluster privileges or ACLs cannot be strictly scoped. Use the [dedicated cluster installer](atelier-dedicated-postgres.md) on the reviewed server.

## Persistent gateway route table
The opt-in HTTPS gateway can load an active routing snapshot on every request. Set `ATELIER_GATEWAY_TRUSTED_ROUTES` to an absolute canonical JSON file, `ATELIER_GATEWAY_REGISTRY_UID` to the separate operator's numeric Unix UID and `ATELIER_GATEWAY_MAX_ACTIVE` to the reviewed cap. Keep the static map as `[]`. Give the gateway read access only. The operator owns the file and directory. Neither may be group- or world-writable. The file contains only route IDs, ports and 32-hex-character generations, never credentials.

As the operator, pass the desired full JSON array to `node --import tsx scripts/atelier-publish-routes.ts "$reviewed_routes_file" "$registry_path"`. Each route must identify itself and pass readiness before the replacement is made. Change its generation whenever a runtime is replaced, even if it uses the same port. Removing a route invalidates its tickets. A missing or unreadable registry drops all tenant routes while the legacy and central routes keep their normal routing. Keep source and replacement under operator control and serialize writes. The current tool does not launch a runtime or connect the registry to the web onboarding queue.

A capacity setting is an upper bound on the number of registered routes. It is not a concurrency benchmark or a maximum number of processes. Keep the preview queue and tenant restore endpoints disabled until an isolated worker, runtime supervision, per-tenant destination guards and an authenticated staging rehearsal are in place.

## Dedicated operator bootstrap
Run `scripts/atelier-provisioning-operator.sql` as the PostgreSQL owner on the dedicated Atelier cluster only. Connect to `postgres` using the cluster's reviewed endpoint and pass `cluster_anchor` and `operator_role` as psql variables. The script refuses unexpected databases, a missing anchor or a pre-existing operator. It creates a separate login with only the cluster-level creation privileges needed for this provisioner. Use psql's interactive `\\password` on that cluster to set its credential and store the connection in an operator-only configuration. The web application and gateway must not read it. The isolated CI runner creates its own disposable credential.

Bound workspace application pools are limited to four live connections per process. This does not reserve a slot or start a process. The gateway route cap and database pool limit do not replace benchmarks or a bounded runtime supervisor.

The December 4 live read-only inventory found eight other databases with PUBLIC CONNECT on the existing cluster. Revoking PUBLIC CONNECT on the single legacy Atelier database cannot isolate new tenant credentials from those applications. Use a separate cluster and leave the existing cluster grants alone. The operator bootstrap creates a protected cluster marker and revokes PUBLIC CONNECT on the dedicated cluster's maintenance database only, after directly granting access to the operator. Set `ATELIER_PROVISION_SCOPE=dedicated` and `ATELIER_PROVISION_CLUSTER_ANCHOR` for the standalone operator command. It verifies the marker, checks that the legacy database is absent and refuses unexpected database names or public connection privileges before creating a new role. This is separate from activating the web queue and worker. [Staging inventory](https://github.com/Nima-Aini/hekmat-atelier-erp/actions/runs/47333968195)
