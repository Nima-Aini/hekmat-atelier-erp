# Dedicated Atelier PostgreSQL installation

On the reviewed Linux staging host, from the exact reviewed PR checkout, run:

```bash
sudo bash scripts/bootstrap-atelier-postgres.sh --apply
```

This command uses the installed PostgreSQL 16 binaries and reserves a free local-only port in 55432–55449. It requires two CPUs, 1.5 GiB available memory, and 5 GiB available disk before starting. It creates a separate system account, systemd service, data directory and private operator environment. The PostgreSQL service has a 512 MiB memory ceiling, a one-CPU quota and 24 PostgreSQL connections. The latter is a service ceiling and does not establish a measured atelier capacity.

The installer compares existing managed configuration and validates the data directory, operator privileges and database ACL before enabling the service. When successful, the last output contains `ready: dedicated PostgreSQL 16`, the loopback port and systemd resource counters. An unexpected pre-existing state requires inspection before rerunning. The credential file is root-only at `/etc/hekmat-atelier-postgres/operator.env`. Load it exclusively into the dedicated provisioning operator using a systemd `EnvironmentFile`. Set `ATELIER_PROVISION_LEGACY_DATABASE` to the verified legacy database name only in that operator environment.

To stop the dedicated cluster and disable startup while preserving every dedicated database and credential:

```bash
sudo systemctl disable --now hekmat-atelier-postgres.service
```

After stopping tenant ingress and runtimes, the same installer command can validate and restart an unchanged installation. Use the existing staging readiness check for legacy Atelier before and after the operation.
