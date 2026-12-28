# درگاه ورود چند آتلیه روی یک دامنه: پیش‌نمایش محلی

This is a disabled-by-default, standalone HTTP gateway. It binds only to loopback and is not launched by the existing application or deployment scripts. Do not direct live traffic to it yet.

## Behavior

- The existing `/employee-login` remains the only employee login page. Existing **unprefixed** login names go only to the legacy instance. New usernames presented to their users reserve the first colon as a separator: `alpha:username`. The user still enters a single username and password. The gateway chooses only the fixed backend for `alpha` and passes `username` into that backend’s existing employee login. Credentials are never probed across instances, an unregistered slug never falls back, and the staff-creation workflow is unchanged.
- `/platform` and `/api/platform` always target the central upstream; they do not get an employee or gateway credential. A tenant or legacy response cannot set the control-plane cookie.
- A tenant credential is held inside one origin-bound authenticated encrypted (AES-256-GCM) routing cookie, not exposed to the browser as a regular employee cookie. This prevents a detached router cookie from forwarding a tenant’s inner employee cookie to the legacy backend. The opaque cookie is HttpOnly, SameSite=Lax, and under HTTPS it is host-only and Secure. The gateway decrypts that token and reinjects the one upstream employee cookie only into its original registered tenant, and invalidates tickets when that tenant's fixed port changes. It does not substitute for each backend’s own employee-session checks, or for unique backend signing keys. Logout clears the cookie; old DAO sessions remain governed by their upstream account/session invalidation.
- Unsafe methods require an exact matching public Origin. Host must match configuration. Targets are distinct fixed TCP ports on `127.0.0.1`, not user- or database-supplied URLs. Client forwarding headers are stripped. A malformed ticket or unavailable workspace fails closed without touching legacy data. The gateway checks the selected local backend’s bound workspace ID before forwarding credentials or tenant requests. This catches accidental port reassignment; trusted local service isolation remains necessary. The internal identity route is never forwarded to clients. Backup routes are blocked in tenant preview. Static Next assets are served by the legacy build; all production instances must use the exact same build artifacts.

## Local startup contract

Use disposable private PostgreSQL databases, the separate workspace bindings from the platform-account foundation, and a distinct signing secret per instance. Start dedicated HTTPS-facing services only via a separate authorized review; local proof uses one loopback container and Next development instances. The gateway expects:

- `ATELIER_GATEWAY_ENABLED=true` to opt in.
- `ATELIER_GATEWAY_LEGACY_NAMESPACE_CHECKED=true` only after checking on the target legacy database that **no existing employee username contains a colon**. Use an operator-run, read-only count such as `SELECT count(*) FROM employee_accounts WHERE strpos(username, ':') > 0;`, requiring zero. Do not print account names. Do not set the flag on an unverified environment. The gateway does not connect to legacy database or audit the result itself.
- `ATELIER_GATEWAY_PUBLIC_ORIGIN=https://<existing-host>` for HTTPS ingress. For local proof only use `http://127.0.0.1:<gateway-port>` and `ATELIER_GATEWAY_LOOPBACK_PREVIEW=true`.
- `ATELIER_GATEWAY_PORT`, `ATELIER_GATEWAY_LEGACY_PORT`, and optionally `ATELIER_GATEWAY_PLATFORM_PORT` (defaults to the legacy port for the current colocated platform deployment). No tenant can use these ports.
- `ATELIER_GATEWAY_TENANT_PORTS` as a trusted server-only startup JSON array of records `{"id":"alpha","port":35842}`. Unknown IDs and duplicate ports are rejected. There is no live registry reload. Use the reviewed provisioning manifest to populate this configuration, not browser input.
- `ATELIER_GATEWAY_SEALING_KEY` as a separate server-only 32-byte random key in hexadecimal encoding. Do not reuse any employee or platform key. Rotation signs everyone out from the gateway route; preserve the legacy pathway for approved rollback only.

Then run `node --import tsx scripts/atelier-gateway.ts` from the checkout. Platform registry configuration and databases remain independent. Store all credentials outside Git. No release instructions in this file authorize touching a server.

## Verification and release limits

`tests/atelier-gateway.test.ts` uses real HTTP sockets and disposable synthetic upstreams. It checks ordinary legacy login, two isolated same-host login routes, secure session metadata, expired and modified opaque tickets, cross-origin rejection, malicious redirect rejection, platform cookie separation, unavailable tenant no-fallback and disabled tenant backup routes. It does not test a real public ingress or permit an activation.

A synthetic local end-to-end harness also exercises live Next routes and real PostgreSQL instances through a single loopback HTTP address. Before release, verify the existing public HTTPS hostname in explicitly approved staging; inventory legacy username collisions; verify unique per-instance employee and platform secrets and runtime roles; isolate files, integration credentials, maintenance, upload and backup/restore paths; configure production TLS, ingress with trusted client IP/rate limits, cache bypass, probe health, and repeatable rollout and rollback. Ensure platform account UI and delivery instructions present the fully qualified tenant login names without altering existing personnel creation.
