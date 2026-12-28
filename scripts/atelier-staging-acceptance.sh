#!/usr/bin/env bash
# Explicitly exercise and then archive only the fresh synthetic staging ateliers.
set -euo pipefail
umask 077
[[ $EUID == 0 ]]
config=/etc/hekmat-atelier-live
credential=$config/acceptance-secret
state=/var/lib/hekmat-atelier-live/state
operator=hekmat-at-op
[[ -f $credential && ! -L $credential && $(stat -c '%u:%a' "$credential") == 0:600 ]] || exit 0
[[ -z $(find "$state" -maxdepth 1 -name '*.json' -print -quit) ]] ||
  { echo "Acceptance requires an empty Atelier service registry."; exit 1; }
password=$(< "$credential")
[[ $password =~ ^[0-9a-f]{48}$ ]]
ATELIER_STAGING_ACCEPTANCE=true CI_PLATFORM_PASSWORD="$password" node scripts/atelier-live-service-drill.mjs
unset password

/usr/lib/postgresql/16/bin/pg_isready -q -h 127.0.0.1 -p 55432
runuser -u hekmat-pg -- /usr/lib/postgresql/16/bin/psql -X -qAt -h /run/hekmat-atelier-postgres -p 55432 -U hekmat-pg -d postgres \
  -c "SELECT 'connection_count=' || count(*) FROM pg_stat_activity WHERE backend_type='client backend';"
df -h --output=avail /var/lib/hekmat-atelier-live | tail -n 1

# Free the bounded slots for the owner. Preserve the fixture databases and files.
for id in drill-alpha drill-beta; do
  [[ -f $state/$id.json && -f $state/instances/$id/provisioned.json ]]
done
[[ $(find "$state" -maxdepth 1 -name '*.json' -type f | wc -l) == 2 ]]
archive=$(mktemp -d /var/lib/hekmat-atelier-live/.acceptance-XXXXXXXX)
chmod 0700 "$archive"
systemctl stop hekmat-atelier-operator.socket hekmat-atelier-operator.service hekmat-atelier-runtime@1.service hekmat-atelier-runtime@2.service
install -m 0644 -o "$operator" -g hekmat-at-gw /dev/null /var/lib/hekmat-atelier-live/routes/active.json
mv -- "$state" "$archive/state"
for i in 1 2; do
  mv -- "/var/lib/hekmat-atelier-live/slots/$i/workspace.json" "$archive/workspace-$i.json"
  mv -- "/var/lib/hekmat-atelier-slot-$i" "$archive/slot-$i"
done
install -d -o "$operator" -g "$operator" -m 0700 "$state" "$state/instances"
systemctl start hekmat-atelier-operator.socket hekmat-atelier-runtime@1.service hekmat-atelier-runtime@2.service hekmat-atelier-platform.service
curl -fsS --max-time 8 https://atlier.akmaofficial.ir/api/readiness -o /dev/null
for (( attempt=0; attempt<12; attempt++ )); do
  curl -fsS --max-time 4 https://atlier.akmaofficial.ir/platform -o /dev/null 2>/dev/null && break
  sleep 1
done
curl -fsS --max-time 8 https://atlier.akmaofficial.ir/platform -o /dev/null
printf 'staging_acceptance: signed in, created and archived two isolated fixture ateliers\n'
