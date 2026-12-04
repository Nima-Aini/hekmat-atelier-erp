#!/usr/bin/env bash
# Change only the verified staging virtual host. Preserve an exact rollback copy.
set -euo pipefail
umask 077
[[ $EUID == 0 && $# == 1 && ( $1 == --enable || $1 == --rollback ) ]]
site=/etc/nginx/sites-available/hekmat-atelier
config=/etc/hekmat-atelier-live
snapshot=$config/nginx-before.conf
activated=$config/nginx-atelier.conf
ports=$config/ports.env
[[ -f $site && ! -L $site && $(realpath -- "$site") == "$site" && -f $ports &&
   ! -L $ports && $(stat -c '%u:%a' "$ports") == 0:600 ]]
source "$ports"
exec 9>/run/lock/hekmat-atelier-ingress.lock
flock -n 9
write_site() {
  local candidate=$1 tmp
  tmp=$(mktemp /etc/nginx/sites-available/.atelier-ingress.XXXXXXXX)
  install -m "$(stat -c '%a' "$site")" "$candidate" "$tmp"
  mv -Tf "$tmp" "$site"
}
reload_site() { nginx -t >/dev/null 2>&1 && systemctl reload nginx; }
if [[ $1 == --rollback ]]; then
  if [[ ! -f $snapshot || ! -f $activated ]] || cmp -s "$site" "$snapshot"; then exit 0; fi
  cmp -s "$site" "$activated" || { echo "Atelier ingress was edited separately; automatic rollback stopped."; exit 1; }
  write_site "$snapshot"
  reload_site
  exit
fi
systemctl is-active --quiet hekmat-atelier-legacy.service
pid=$(systemctl show -p MainPID --value hekmat-atelier-legacy.service)
[[ $(ps -o uid= -p "$pid" | xargs) == "$(id -u hekmat-at-legacy)" ]]
curl -fsS --max-time 5 -H 'Host: atlier.akmaofficial.ir' "http://127.0.0.1:$ATELIER_GATEWAY_PORT/platform" -o /dev/null
if [[ ! -f $snapshot ]]; then install -m 0600 "$site" "$snapshot"; fi
[[ ! -L $snapshot && $(stat -c '%u:%a' "$snapshot") == 0:600 ]]
if [[ -f $activated ]] && cmp -s "$site" "$activated"; then exit 0; fi
cmp -s "$site" "$snapshot" || { echo "Atelier ingress differs from its reviewed baseline."; exit 1; }
python3 - "$snapshot" "$ATELIER_GATEWAY_LEGACY_PORT" "$ATELIER_GATEWAY_PORT" > "$activated" <<'PY'
import re, sys
config, legacy, gateway = sys.argv[1:]
with open(config) as fd:
    content = fd.read()
names = re.findall(r'^\s*server_name\s+([^;]+);', content, re.M)
if not names or any(name.strip() != 'atlier.akmaofficial.ir' for name in names):
    sys.exit('Only the verified Atelier HTTPS host may be changed.')
pattern = r'(^\s*proxy_pass\s+)http://(?:127\.0\.0\.1|localhost):' + re.escape(legacy) + r'(/?)(\s*;)'
candidate, count = re.subn(pattern, lambda m: m[1] + 'http://127.0.0.1:' + gateway + m[2] + m[3], content, flags=re.M)
if count != 1:
    sys.exit('Expected one verified legacy proxy destination.')
sys.stdout.write(candidate)
PY
write_site "$activated"
verified=0
if reload_site; then
  # The Nginx reload returns before every old worker has released its listener.
  # Confirm the real HTTPS virtual host after the new configuration has taken effect.
  for (( attempt=0; attempt<20; attempt++ )); do
    if curl -fsS --max-time 4 https://atlier.akmaofficial.ir/api/readiness -o /dev/null 2>/dev/null &&
       curl -fsS --max-time 4 https://atlier.akmaofficial.ir/platform -o /dev/null 2>/dev/null; then
      verified=1
      break
    fi
    sleep 1
  done
fi
if [[ $verified != 1 ]]; then
  readiness_status=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' https://atlier.akmaofficial.ir/api/readiness || true)
  platform_status=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' https://atlier.akmaofficial.ir/platform || true)
  printf 'Atelier HTTPS check did not converge: readiness=%s platform=%s\n' "$readiness_status" "$platform_status" >&2
  write_site "$snapshot"
  reload_site
  echo "Atelier ingress was restored after the HTTPS check failed." >&2
  exit 1
fi
printf 'Atelier HTTPS gateway health verified.\n'
