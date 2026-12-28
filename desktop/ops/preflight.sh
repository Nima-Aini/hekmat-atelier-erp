#!/bin/bash
# Read-only on Hakmat staging. Only aggregate values, no configuration contents.
set -euo pipefail
export LC_ALL=C
expected=33da14eead70f3319e8a63797c45cbf99dbfc2c1
test "$(cat /opt/hekmat-atelier-live/current/RELEASE_SHA)" = "$expected"
test -f /etc/hekmat-atelier-live/activate-staging
test -r /etc/hekmat-atelier-live/legacy.env
for unit in nginx hekmat-atelier-{legacy,gateway,platform,postgres}.service hekmat-atelier-operator.socket; do
 printf '%s ' "$unit"
 systemctl is-active "$unit"
done
test "$(systemctl show hekmat-atelier-legacy.service -p User --value)" = hekmat-at-legacy
printf 'cpu='; nproc
awk '/^Mem(Total|Available):/{print $1,$2,"KiB"}' /proc/meminfo
awk '{print "load",$1,$2,$3}' /proc/loadavg
vmstat 1 3 | tail -1 | awk '{print "cpu_idle_pct",$15}'
for target in /opt /var/lib /var/backups/hekmat-atelier; do
 printf '%s available_MiB=' "$target"
 df -Pm "$target" | awk 'END{print $4}'
done
test -w /var/backups/hekmat-atelier
printf 'nonempty_backup_files='
find /var/backups/hekmat-atelier -maxdepth 1 -type f -size +0c -printf . | wc -c
for url in https://atlier.akmaofficial.ir/api/readiness https://atlier.akmaofficial.ir/platform https://akmaofficial.ir https://pakhshpanel.ir; do
 curl -fsSL --max-time 12 -o /dev/null -w "%{http_code} %{time_total}s $url\n" "$url"
done
printf 'deployed=%s\n' "$expected"
if command -v fc-match >/dev/null; then fc-match -f '%{family}\n' ':lang=fa'; fi
for app in chromium chromium-browser google-chrome /opt/managed/chromium/chrome; do
 if command -v "$app" >/dev/null; then echo "browser=$app"; fi
done
echo 'Read-only inventory complete. Independently confirm the last verified backup.'
