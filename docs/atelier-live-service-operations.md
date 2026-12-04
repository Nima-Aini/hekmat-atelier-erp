# Atelier staging services

`deploy.sh` recognizes the root-owned, mode-0600 staging activation marker at `/etc/hekmat-atelier-live/activate-staging`. Configure the central administrator from the deployed Atelier checkout with a terminal:

```bash
sudo env "PATH=$PATH" bash scripts/configure-atelier-platform.sh '<platform-username>'
```

The password is read without echoing. The script writes the administrator hash and a fresh independent session key to a protected file and restarts the console if it is running. It derives the legacy database connection from the existing local deployment settings. PostgreSQL operator credentials remain scoped to the systemd operator service.

There are two dedicated runtime slots. Each slot has a distinct Unix identity and private data directory. A suspended atelier keeps its assigned slot and its data. Configuration changes beyond two ateliers require a reviewed expansion of isolated slots. Runtime status is reported in the central console.

Tenant backups are created, downloaded, checked and restored through the normal backup panel. A restore validates the archive and writes to the atelier's bound, isolated candidate database. It leaves the running database intact. External archive upload and direct switching to a restored candidate are disabled for tenant runtimes. Legacy backup behavior remains available.

The preflight expects the verified Nginx virtual host and legacy backup directory from this staging server. Ingress rollback restores its exact captured config when it still matches the managed cutover:

```bash
sudo bash scripts/atelier-ingress.sh --rollback
```
