#!/usr/bin/env bash
# Run only on a disposable GitHub runner.
set -euo pipefail
umask 077
[[ ${CI:-} == true && ${GITHUB_ACTIONS:-} == true ]]
sudo bash scripts/bootstrap-atelier-postgres.sh --apply
sudo install -d -m 0700 /etc/hekmat-atelier-live
sudo test ! -e /etc/hekmat-atelier-live/legacy.env
printf 'GEMINI_API_KEY="%s"\nLEGACY_ONLY_CANARY=isolated\n' "$(openssl rand -hex 24)" | sudo sh -c 'umask 077; cat > /etc/hekmat-atelier-live/legacy.env'
node --test scripts/atelier-gemini-check.mjs
platform_secret=$(openssl rand -hex 32)
legacy_secret=$(openssl rand -hex 32)
legacy_password=$(openssl rand -hex 24)
printf '%s\n' "$platform_secret" | sudo "$(command -v node)" --import tsx scripts/atelier-platform-admin-config.ts fixture-platform /etc/hekmat-atelier-live/platform.env
printf 'DATABASE_URL=%s\nPLATFORM_ADOPT_LEGACY=true\n' "$DATABASE_URL" | sudo tee -a /etc/hekmat-atelier-live/platform.env >/dev/null
printf 'ATELIER_PROVISION_LEGACY_DATABASE=atelier_live_ci\n' | sudo sh -c 'umask 077; cat > /etc/hekmat-atelier-live/operator-scope.env'
legacy_data=$(mktemp -d)
mkdir -m 0700 "$legacy_data/backups"
cp -R .next/static .next/standalone/.next/static
cp -R public .next/standalone/public
NODE_ENV=production HOSTNAME=127.0.0.1 PORT=35790 \
  AUTH_SECRET="$legacy_secret" INITIAL_ADMIN_USERNAME=fixture-legacy INITIAL_ADMIN_PASSWORD="$legacy_password" \
  BACKUP_STORAGE_DRIVER=local BACKUP_LOCAL_PATH="$legacy_data/backups" \
  node .next/standalone/server.js > "$legacy_data/server.log" 2>&1 &
legacy_pid=$!
trap 'kill "$legacy_pid" 2>/dev/null || true' EXIT
for (( attempt=0; attempt<60; attempt++ )); do
  curl -fsS --max-time 2 http://127.0.0.1:35790/api/readiness -o /dev/null 2>/dev/null && break
  sleep 1
done
# Only the disposable service copy receives this synthetic distribution pin.
# No runtime overrides, real installer, root key or production website involved.
(
  sudo test ! -e /opt/hekmat
  fixture="$legacy_data/distribution"
  printf 'HEKMAT CI synthetic installer fixture' > "$fixture"
  sudo install -D -m644 "$fixture" /opt/hekmat/installers/0.4.0/Hekmat-Atelier-Setup-Windows10-11-x64.exe
  pin=$(sha256sum "$fixture" | cut -d' ' -f1)
  cp scripts/common-installer.ts "$legacy_data/original.ts"
  trap 'cp "$legacy_data/original.ts" scripts/common-installer.ts' EXIT
  sed -i -E 's/^(export const releaseHash = )"[a-f0-9]{64}";/\1"'"$pin"'";/' scripts/common-installer.ts
  grep -Fq "$pin" scripts/common-installer.ts
  sudo env "PATH=$PATH" bash scripts/install-atelier-services.sh --install "$PWD" 35790
)
gateway_port=$(sudo awk -F= '/^ATELIER_GATEWAY_PORT=/{print $2}' /etc/hekmat-atelier-live/ports.env)
if ! CI_GATEWAY_PORT="$gateway_port" CI_PLATFORM_PASSWORD="$platform_secret" CI_LEGACY_PASSWORD="$legacy_password" \
  node scripts/atelier-live-service-drill.mjs; then
  sudo journalctl -u hekmat-atelier-operator.service -u 'hekmat-atelier-runtime@*.service' --no-pager -n 55 |
    sed -E 's#postgres(ql)?://[^[:space:]"]+#postgresql://[REDACTED]#g'
  exit 1
fi
sudo -u hekmat-at-web test ! -r /etc/hekmat-atelier-postgres/operator.env
sudo -u hekmat-at-web test ! -r /var/lib/hekmat-atelier-live/slots/1/workspace.json
sudo -u hekmat-at-s2 test ! -r /var/lib/hekmat-atelier-live/slots/1/workspace.json
sudo -u hekmat-at-s2 test ! -r /var/lib/hekmat-atelier-slot-1/drill-alpha/backups
sudo systemctl show hekmat-atelier-runtime@1.service hekmat-atelier-runtime@2.service -p CPUUsageNSec -p MemoryCurrent
