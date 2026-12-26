#!/usr/bin/env bash
# Install only the Atelier units and activate them on loopback. Ingress is managed separately.
set -euo pipefail
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }

[[ $EUID == 0 && $# == 3 && $1 == --install ]] || fail "Usage: sudo bash scripts/install-atelier-services.sh --install PROJECT_DIR LEGACY_PORT"
project=$(realpath -- "$2")
legacy_port=$3
[[ $project != / && -f $project/package-lock.json && -f $project/scripts/atelier-live-operator.ts &&
   -f $project/.next/standalone/server.js && -d $project/.next/static &&
   $legacy_port =~ ^[0-9]{4,5}$ ]] || fail "An exact prebuilt Atelier checkout and verified legacy port are required."
[[ $(ps -p 1 -o comm=) == systemd ]] || fail "systemd is required."
for cmd in git rsync node curl install ss systemctl useradd runuser flock; do command -v "$cmd" >/dev/null || fail "Missing dependency: $cmd."; done
sha=$(git -C "$project" rev-parse HEAD)
[[ $sha =~ ^[a-f0-9]{40}$ ]] || fail "Invalid release identity."

root=/var/lib/hekmat-atelier-live
config=/etc/hekmat-atelier-live
prefix=/opt/hekmat-atelier-live
unit=/etc/systemd/system
operator_env=/etc/hekmat-atelier-postgres/operator.env
op=hekmat-at-op
gw=hekmat-at-gw
web=hekmat-at-web
slot1=hekmat-at-s1
slot2=hekmat-at-s2
web_env=$config/platform.env
systemctl is-active --quiet hekmat-atelier-postgres.service || fail "Dedicated PostgreSQL is not ready."
[[ -f $operator_env && ! -L $operator_env && $(stat -c '%u:%a' "$operator_env") == 0:600 ]] || fail "Dedicated operator environment is not protected."
[[ -f $web_env && ! -L $web_env && $(stat -c '%u:%a' "$web_env") == 0:600 ]] || fail "Create the protected platform environment first."
curl -fsS --max-time 8 "http://127.0.0.1:$legacy_port/api/readiness" -o /dev/null || fail "Verified legacy upstream is unavailable."
for path in "$root" "$config" "$prefix"; do [[ ! -L $path ]] || fail "Unexpected link at an Atelier service directory."; done

exec 9>/run/lock/hekmat-atelier-services.lock
flock -n 9 || fail "Another Atelier service installation is running."
available=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)
disk=$(df --output=avail -k /opt | awk 'NR==2 {print $1}')
printf 'service_preflight: mem_available_kib=%s disk_available_kib=%s cpus=%s\n' "$available" "$disk" "$(nproc)"
(( disk > 4 * 1024 * 1024 && $(nproc) >= 2 )) || fail "Atelier service installation requires 4 GiB free disk and two CPUs."
if [[ ! -f $config/ports.env ]]; then
  (( available > 1700 * 1024 )) || fail "Insufficient free memory for first Atelier service activation."
fi

create_identity() {
  local name=$1
  if ! getent passwd "$name" >/dev/null; then
    ! getent group "$name" >/dev/null || fail "Unexpected preexisting service group."
    useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin "$name"
  fi
  [[ $(getent passwd "$name" | cut -d: -f6-7) == /nonexistent:/usr/sbin/nologin &&
     $(id -gn "$name") == "$name" && $(id -Gn "$name") == "$name" && $(id -u "$name") != 0 ]] ||
    fail "Unexpected service identity."
}
for identity in "$op" "$gw" "$web" "$slot1" "$slot2"; do create_identity "$identity"; done
install -d -o root -g root -m 0755 "$prefix" "$prefix/releases"
install -d -o root -g root -m 0711 "$root" "$root/slots"
install -d -o root -g root -m 0700 "$config"
install -d -o "$op" -g "$op" -m 0700 "$root/state" "$root/state/instances"
install -d -o "$op" -g "$gw" -m 2750 "$root/routes"
install -d -o "$op" -g "$slot1" -m 2710 "$root/slots/1"
install -d -o "$op" -g "$slot2" -m 2710 "$root/slots/2"

node "$project/scripts/atelier-gemini-credential.mjs" || fail "Runtime Gemini configuration unavailable."

if [[ ! -e $config/ports.env ]]; then
  used_ports=$(ss -H -ltn | awk '{sub(/^.*:/,"",$4); print $4}')
  ports=()
  for candidate in {35840..35869}; do
    if [[ $candidate != "$legacy_port" ]] && ! grep -Fxq "$candidate" <<< "$used_ports"; then
      ports+=("$candidate")
      [[ ${#ports[@]} == 4 ]] && break
    fi
  done
  [[ ${#ports[@]} == 4 ]] || fail "Four loopback ports are required for Atelier services."
  {
    printf 'ATELIER_GATEWAY_PORT=%s\n' "${ports[0]}"
    printf 'ATELIER_GATEWAY_PLATFORM_PORT=%s\n' "${ports[1]}"
    printf 'ATELIER_SLOT_1_PORT=%s\n' "${ports[2]}"
    printf 'ATELIER_SLOT_2_PORT=%s\n' "${ports[3]}"
    printf 'ATELIER_GATEWAY_LEGACY_PORT=%s\n' "$legacy_port"
  } > "$config/ports.env"
fi
[[ ! -L $config/ports.env && $(stat -c '%u:%a' "$config/ports.env") == 0:600 ]] || fail "Unsafe port configuration."
source "$config/ports.env"
[[ $ATELIER_GATEWAY_LEGACY_PORT == "$legacy_port" ]] || fail "The recorded legacy port differs from the deployment port."
if [[ ! -e $config/gateway.env ]]; then
  printf 'ATELIER_GATEWAY_SEALING_KEY=%s\n' "$(openssl rand -hex 32)" > "$config/gateway.env"
fi
[[ ! -L $config/gateway.env && $(stat -c '%u:%a' "$config/gateway.env") == 0:600 ]] || fail "Unsafe gateway configuration."

node_source=$(realpath -- "$(command -v node)")
install -m 0755 "$node_source" "$prefix/node"
release=$prefix/releases/$sha
if [[ ! -d $release ]]; then
  scratch=$(mktemp -d "$prefix/releases/.release.XXXXXXXX")
  chmod 0755 "$scratch"
  install -d -o root -g root -m 0755 "$scratch/.next" "$scratch/.next/standalone" "$scratch/.next/standalone/.next"
  rsync -rlpt --chmod=D755,Fugo+r,Fu+w,Fgo-w \
    --exclude='.env*' --exclude='/backups/' --exclude='/public/uploads/' --exclude='/private-print-fixtures/' \
    "$project/.next/standalone/" "$scratch/.next/standalone/"
  rsync -rlpt --chmod=D755,Fugo+r,Fu+w,Fgo-w "$project/.next/static/" "$scratch/.next/standalone/.next/static/"
  rsync -rlpt --chmod=D755,Fugo+r,Fu+w,Fgo-w --exclude='uploads/' --exclude='*.env*' "$project/public/" "$scratch/.next/standalone/public/"
  rsync -rlpt --chmod=D755,Fugo+r,Fu+w,Fgo-w \
    "$project/scripts" "$project/src" "$project/node_modules" "$project/package.json" "$project/tsconfig.json" "$scratch/"
  printf '%s\n' "$sha" > "$scratch/RELEASE_SHA"
  mv -T -- "$scratch" "$release"
fi
[[ ! -L $release && $(stat -c '%U' "$release") == root && $(cat "$release/RELEASE_SHA") == "$sha" ]] || fail "Untrusted release directory."
for service_account in "$web" "$slot1" "$slot2"; do
  runuser -u "$service_account" -- test -r "$release/.next/standalone/server.js" ||
    fail "The isolated service cannot read the immutable release entry point."
done

atomic_link() {
  ln -s "$1" "$prefix/.current-$$"
  mv -Tf "$prefix/.current-$$" "$prefix/current"
}
previous=$(readlink "$prefix/current" || true)
atomic_link "$release"
printf 'GIT_SHA=%s\n' "$sha" > "$config/release.env"

write_unit() {
  local output=$unit/$1
  local tmp
  [[ ! -L $output ]] || fail "Unexpected link at an Atelier unit."
  tmp=$(mktemp "$unit/.hekmat-atelier.XXXXXXXX")
  cat > "$tmp"
  chmod 0644 "$tmp"
  mv -Tf "$tmp" "$output"
}
sandbox() {
  cat <<EOF
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes
ProtectSystem=strict
ProtectProc=invisible
RestrictSUIDSGID=yes
UMask=0077
Restart=on-failure
RestartSec=5
TasksMax=80
WorkingDirectory=$prefix/current
EOF
}
{
cat <<EOF
[Unit]
Description=Hakmat Atelier operator socket
[Socket]
ListenStream=/run/hekmat-atelier/control.sock
SocketUser=root
SocketGroup=$web
SocketMode=0660
DirectoryMode=0755
RemoveOnStop=yes
Service=hekmat-atelier-operator.service
[Install]
WantedBy=sockets.target
EOF
} | write_unit hekmat-atelier-operator.socket
{
cat <<EOF
[Unit]
Description=Hakmat Atelier provisioning operator
Requires=hekmat-atelier-operator.socket hekmat-atelier-postgres.service
After=hekmat-atelier-operator.socket hekmat-atelier-postgres.service
[Service]
User=$op
Group=$op
SupplementaryGroups=$slot1 $slot2
EnvironmentFile=$config/ports.env
EnvironmentFile=$config/operator-scope.env
EnvironmentFile=$operator_env
Environment=HOME=$root/state
ExecStart=$prefix/node --import tsx scripts/atelier-live-operator.ts
ReadWritePaths=$root/state $root/routes $root/slots
MemoryHigh=200M
MemoryMax=360M
CPUQuota=80%
EOF
sandbox
} | write_unit hekmat-atelier-operator.service
{
cat <<EOF
[Unit]
Description=Hakmat Atelier bounded tenant runtime %i
After=hekmat-atelier-postgres.service
Requires=hekmat-atelier-postgres.service
[Service]
User=hekmat-at-s%i
Group=hekmat-at-s%i
StateDirectory=hekmat-atelier-slot-%i
StateDirectoryMode=0700
EnvironmentFile=$config/ports.env
EnvironmentFile=$config/release.env
LoadCredential=gemini:$config/runtime-gemini
LimitCORE=0
Environment=ATELIER_OPERATOR_UID=$(id -u "$op")
ExecStart=$prefix/node --import tsx scripts/atelier-live-slot.ts %i
MemoryHigh=320M
MemoryMax=440M
CPUQuota=75%
EOF
sandbox
printf '[Install]\nWantedBy=multi-user.target\n'
} | write_unit hekmat-atelier-runtime@.service
{
cat <<EOF
[Unit]
Description=Hakmat Atelier central platform
After=network.target hekmat-atelier-operator.socket
Wants=hekmat-atelier-operator.socket
[Service]
User=$web
Group=$web
EnvironmentFile=$config/ports.env
EnvironmentFile=$config/release.env
EnvironmentFile=$web_env
Environment=NODE_ENV=production HOSTNAME=127.0.0.1 PLATFORM_CONTROL_ONLY=true PLATFORM_ACCOUNTS_ENABLED=true PLATFORM_LIVE_PROVISION=true PLATFORM_DB_TLS=local-only
ExecStart=/bin/sh -c 'export PORT=\$\$ATELIER_GATEWAY_PLATFORM_PORT; exec $prefix/node .next/standalone/server.js'
MemoryHigh=280M
MemoryMax=400M
CPUQuota=70%
EOF
sandbox
printf '[Install]\nWantedBy=multi-user.target\n'
} | write_unit hekmat-atelier-platform.service
{
cat <<EOF
[Unit]
Description=Hakmat Atelier same-host gateway
After=network.target hekmat-atelier-platform.service
Wants=hekmat-atelier-platform.service
[Service]
User=$gw
Group=$gw
EnvironmentFile=$config/ports.env
EnvironmentFile=$config/gateway.env
Environment=ATELIER_GATEWAY_ENABLED=true ATELIER_GATEWAY_PUBLIC_ORIGIN=https://atlier.akmaofficial.ir ATELIER_GATEWAY_LEGACY_NAMESPACE_CHECKED=true ATELIER_GATEWAY_TENANT_PORTS=[] ATELIER_GATEWAY_MAX_ACTIVE=2 ATELIER_TENANT_BACKUPS_ENABLED=true
Environment=ATELIER_GATEWAY_TRUSTED_ROUTES=$root/routes/active.json ATELIER_GATEWAY_REGISTRY_UID=$(id -u "$op")
ExecStart=$prefix/node --import tsx scripts/atelier-gateway.ts
MemoryHigh=105M
MemoryMax=175M
CPUQuota=60%
EOF
sandbox
printf '[Install]\nWantedBy=multi-user.target\n'
} | write_unit hekmat-atelier-gateway.service

[[ -f $config/operator-scope.env && ! -L $config/operator-scope.env && $(stat -c '%u:%a' "$config/operator-scope.env") == 0:600 ]] ||
  fail "Record the verified legacy database name in the operator scope first."
systemctl daemon-reload
services=(hekmat-atelier-operator.socket hekmat-atelier-runtime@1.service hekmat-atelier-runtime@2.service hekmat-atelier-platform.service hekmat-atelier-gateway.service)
recover() {
  if [[ -n $previous && $previous != "$release" && -f $previous/RELEASE_SHA ]]; then
    atomic_link "$previous"
    printf 'GIT_SHA=%s\n' "$(cat "$previous/RELEASE_SHA")" > "$config/release.env"
    systemctl restart "${services[@]}" >/dev/null || true
  else
    systemctl stop "${services[@]}" hekmat-atelier-operator.service >/dev/null || true
  fi
}
trap 'recover' ERR
systemctl stop hekmat-atelier-operator.service
systemctl restart "${services[@]}"
for (( attempt=0; attempt<45; attempt++ )); do
  if curl -fsS --max-time 3 -H 'Host: atlier.akmaofficial.ir' "http://127.0.0.1:$ATELIER_GATEWAY_PORT/platform" -o /dev/null &&
     curl -fsS --max-time 3 -H 'Host: atlier.akmaofficial.ir' "http://127.0.0.1:$ATELIER_GATEWAY_PORT/api/readiness" -o /dev/null &&
     runuser -u "$web" -- curl -fsS --max-time 5 --unix-socket /run/hekmat-atelier/control.sock \
       -H 'Content-Type: application/json' --data '{}' http://localhost/list -o /dev/null; then
    systemctl enable "${services[@]}" >/dev/null
    printf 'service_ready: release=%s gateway_port=%s runtime_slots=2\n' "$sha" "$ATELIER_GATEWAY_PORT"
    exit 0
  fi
  sleep 2
done
recover
fail "Atelier services did not pass loopback readiness. Public ingress was not modified."
