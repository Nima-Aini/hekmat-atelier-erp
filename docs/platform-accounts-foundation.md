# پنل مرکزی حساب آتلیه‌ها: زیربنای آزمایشی، غیرفعال به‌صورت پیش‌فرض

The separate Persian console is at `/platform` on the existing hostname. It is not the employee dashboard and the existing employee login cookie has no authority on its endpoints. This foundation lets a platform operator list registered workspaces, initialize a manager only in a prepared blank database, and view/edit/disable/reset accounts already in the existing employee account table. The regular atelier personnel panel remains the only staff creation path. Existing atelier routes and credentials are unchanged when disabled.

**Do not enable on staging or production yet.** The console does not create database roles or databases, and ordinary employee sign-in is still pointed to the legacy application instance. There is no same-host gateway for new instances yet. The control-plane registry accepts only databases provisioned by an authorized operator; the UI cannot register arbitrary connection URLs. No actual atelier has been provisioned by this branch.

## Isolated local proof

1. Use distinct throwaway PostgreSQL databases with unique names and least-privilege roles per atelier; revoke public connect and grant only intended roles on each DB. Never re-use the legacy role or database. Prepare the binding before running migrations; do not start a tenant application on an unbound or uninitialized database.
2. As the separate database operator, create the binding table below in each database and insert its workspace ID using a bound parameter. The application role receives SELECT only on this table; unlike tenant data it does not own it. The operator validates that the dedicated application role cannot connect to another atelier or the legacy database. Grant it CREATE on its public schema only. Run `ATELIER_WORKSPACE_ID=<id> npm run db:migrate` with that dedicated role's `DATABASE_URL`. When PostgreSQL contains the binding, migrations refuse to run unless its ID, database name, restricted active role, and binding permissions match. Bound mode permanently skips the legacy account/balance seed. An intentional rollback to code older than this guard is not safe for a bound workspace.

   ```sql
   CREATE TABLE public.platform_workspace_binding (
     singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
     workspace_id text NOT NULL CHECK (workspace_id ~ '^[a-z][a-z0-9-]{1,39}$')
   );
   ```

3. Use server-only settings: `PLATFORM_ACCOUNTS_ENABLED=true`, `PLATFORM_ADMIN_USERNAME`, `PLATFORM_ADMIN_PASSWORD_HASH` (same scrypt encoding as employee accounts; generate outside Git/logs), `PLATFORM_SESSION_SECRET` (independent 32 random bytes, hex), and `PLATFORM_ATELIERS_JSON` (an array of objects with `id`, `label`, `databaseUrl`). URLs containing credentials belong only in server secrets. Explicit `PLATFORM_DB_TLS=local-only` allows TCP loopback without TLS outside production; no opt-out in production. Deploy behind a verified, rate-limited same-origin management ingress if approved later. The in-process login limiter is not a distributed limiter.
4. Sign in to the local central console as the platform operator; select a prepared database and create its initial manager. The initialization transaction refuses databases with employees, customers, projects or accounting data. It installs a minimal settings row to suppress legacy demo seeding, and stores the normal format employee password hash, never the entered password. On the first new employee instance start, keep `ATELIER_WORKSPACE_ID` set and use a distinct employee session signing key. Bound startup skips the demo seed and refuses to start without an active manager in that database; it never uses the legacy admin environment credentials. The platform controls may not be enabled on a tenant instance.
5. The legacy database is deliberately rejected by configured name/role. An explicit, reviewed migration/adoption path is needed if the existing Hakmat account list must also be visible centrally; do not point this implementation at its database.

## Gates before releasing user access

- Implement and test same-host routing at the application-instance boundary. Use signed, server-only routing state and distinct employee session signing keys for every atelier, guard legacy routing, and never fall back to another atelier on route/instance failure. One login page should accept username/password. For routing without cross-database credential probes, a reserved workspace prefix for newly provisioned login names is a candidate; keep existing legacy usernames unchanged and check for collisions before any cutover.
- Make provisioning private, repeatable and often retried safely; partially created workspaces stay offline, never copy a legacy database or its file directories for default data. Separate backup/restore control, schedules and files, template and attachment files, integration credentials, maintenance state and logs by workspace. Prevent the existing single-instance restore/deploy from operating on the wrong database. On real PostgreSQL, verify roles cannot connect to one another, initialize two separate workspaces, create a staff account from the existing local personnel panel, verify it in the central console, sign in/out through the same hostname, and verify isolation across customer/contract/accounting/backup APIs.
- The tests in `tests/platform-accounts.test.ts` exercise the Next request handlers directly and use two disposable PostgreSQL/WASM databases for SQL and account state; cluster-level role/TLS verification and complete browser end-to-end admission are separate gates, not proven by these tests.

## Local verification performed

- The HTTP proof rendered the actual Next.js `/platform` route and exercised its session and account APIs against two disposable native PostgreSQL 16.16 databases. Both initial manager accounts were created with the same control-plane APIs; a cross-workspace account edit and cross-database connection were refused. Reset responses did not disclose credentials.
- Repeating migrations left customer and financial-account row counts at zero. The normal employee login handler accepted the reset credential in its own tenant database. A staff account created through the unchanged atelier personnel workflow appeared only in the matching central account list.
- No environment outside the disposable local test was changed. The same-host gateway, automatic infrastructure provisioning, persistent login throttling, and cross-atelier isolation of backup/restore and object storage remain release gates. An actual production deployment or browser-wide acceptance is not implied by this verification.

## Administrator credentials and guarded Hakmat account management

Use a private, operator-owned directory (mode 0700) outside the checkout. The command creates a new mode-0600 file and refuses to replace an existing credential file. Run this from the Atelier checkout in Bash with the username and private output path chosen by the operator.

```bash
read -r -s -p 'Platform password: ' platform_password
printf '\n' >&2
printf '%s\n' "$platform_password" | node --import tsx scripts/atelier-platform-admin-config.ts "$platform_username" "$platform_credentials_file"
unset platform_password
```

The generated file holds a salted hash and independent session secret. Keep it private and load it only into the control-plane process at activation. The command leaves the enable flag unset. Never place the provisioning operator connection in this file or the application's environment.

For a reviewed adoption, explicitly set `PLATFORM_ADOPT_LEGACY=true` on the control plane. The `legacy` entry is derived solely from the current Atelier DB connection. The account service checks that the connection matches that database and restricted role and that it is not bound to a tenant before accessing accounts. This exposes the original unprefixed login names to the authenticated platform administrator. Initial-manager creation and role changes for the legacy workspace are rejected. No migration, copy, seed, or reassignment of the legacy database is performed.

On separately bound workspaces, the central administrator may change the account role to manager or Atelier personnel. Changes invalidate existing sessions and are audited. Deactivating or demoting the last active manager is rejected. Local staff creation continues through the personnel panel.

## Staging capacity and activation boundary

A read-only check on December 4, 2026 measured two logical CPUs, 3.73 GiB total memory, 2.44 GiB available memory, no swap, and one existing Atelier listener using about 205 MiB RSS at idle. A one-second idle sample showed no CPU activity. These are point-in-time measurements, not a concurrency or maximum-capacity test.

The staging legacy database grants `PUBLIC CONNECT`. Its application role is deliberately unable to create databases or roles. The existing provisioner rejects putting new tenant roles on that cluster under those conditions. Preserve that rejection. Use a separate PostgreSQL cluster or explicitly review legacy grants and affected identities before installing a dedicated operator. Do not add `CREATEROLE` or `CREATEDB` to the web role.

Do not expose a production queue or route traffic until a bounded worker and runtime supervisor can prove and maintain tenant DB, process and file isolation. A pilot of up to two additional runtimes is a sizing candidate, not an enabled limit. Verify peak RSS and latency under representative concurrent load and reserve capacity for the other applications before increasing it. The current pipeline still deploys only the existing single Atelier process. Provisioning, ingress cutover, per-atelier backup/restore and authenticated live acceptance remain activation gates.
