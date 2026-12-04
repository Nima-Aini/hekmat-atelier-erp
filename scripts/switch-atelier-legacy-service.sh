#!/usr/bin/env bash
# Switch only the reviewed Atelier PM2 process to an unprivileged service.
set -euo pipefail
[[ $EUID == 0 && $# == 3 && $1 =~ ^[a-zA-Z0-9._-]{3,63}$ &&
   $2 =~ ^[0-9]{4,5}$ && $3 =~ ^[a-f0-9]{40}$ ]]
name=$1
port=$2
sha=$3
prefix=/opt/hekmat-atelier-live
config=/etc/hekmat-atelier-live
service=hekmat-atelier-legacy.service
account=hekmat-at-legacy
storage=/var/backups/hekmat-atelier
[[ $(cat "$prefix/current/RELEASE_SHA") == "$sha" &&
   $(stat -c '%u:%a' "$config/legacy.env") == 0:600 && ! -L $config/legacy.env &&
   -d $storage && $(realpath -- "$storage") == "$storage" ]] || { echo "Unsafe protected legacy configuration."; exit 1; }
if ! getent passwd "$account" >/dev/null; then
  ! getent group "$account" >/dev/null
  useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin "$account"
fi
[[ $(getent passwd "$account" | cut -d: -f6-7) == /nonexistent:/usr/sbin/nologin &&
   $(id -u "$account") != 0 && $(id -Gn "$account") == "$account" ]]
[[ -z $(find "$storage" -mindepth 1 -maxdepth 1 ! -type f -print -quit) ]] ||
  { echo "Legacy backup storage contains unexpected entries; no ownership changes made."; exit 1; }
# The scoped directory must remain 0700 for the existing backup service.
find "$storage" -maxdepth 1 -type f -exec chown --no-dereference "$account:$account" -- {} +
chown --no-dereference "$account:$account" "$storage"
chmod 0700 "$storage"

unit=/etc/systemd/system/$service
[[ ! -L $unit ]]
tmp=$(mktemp /etc/systemd/system/.atelier-legacy.XXXXXXXX)
trap 'rm -f -- "$tmp"' EXIT
cat > "$tmp" <<EOF
[Unit]
Description=Hakmat Atelier legacy runtime
After=network.target
[Service]
User=$account
Group=$account
WorkingDirectory=$prefix/current
StateDirectory=hekmat-atelier-legacy
StateDirectoryMode=0700
EnvironmentFile=$config/legacy.env
EnvironmentFile=$config/release.env
Environment=PORT=$port HOSTNAME=127.0.0.1 NODE_ENV=production APP_ENV=staging HOME=/var/lib/hekmat-atelier-legacy
ExecStart=$prefix/node .next/standalone/server.js
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes
ProtectSystem=strict
ProtectProc=invisible
ReadWritePaths=$storage
UMask=0077
Restart=on-failure
RestartSec=5
MemoryHigh=430M
MemoryMax=600M
CPUQuota=100%
[Install]
WantedBy=multi-user.target
EOF
chmod 0644 "$tmp"
mv -Tf "$tmp" "$unit"
systemctl daemon-reload
if pm2 describe "$name" >/dev/null 2>&1; then
  legacy_pid=$(pm2 pid "$name")
  if [[ $legacy_pid =~ ^[1-9][0-9]*$ ]]; then
    pm2 stop "$name" >/dev/null
  fi
fi
systemctl restart "$service"
for (( attempt=0; attempt<40; attempt++ )); do
  if curl -fsS --max-time 3 "http://127.0.0.1:$port/api/readiness" 2>/dev/null |
    node -e 'let s=""; process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{try{const d=JSON.parse(s);process.exit(d.status==="ready"&&d.gitSha===process.argv[1]?0:1)}catch{process.exit(1)}})' "$sha"; then
    systemctl enable "$service" >/dev/null
    printf 'legacy_runtime_ready: uid=%s release=%s\n' "$(id -u "$account")" "$sha"
    exit 0
  fi
  sleep 2
done
systemctl disable --now "$service" >/dev/null
echo "The isolated legacy runtime did not become ready." >&2
exit 1
