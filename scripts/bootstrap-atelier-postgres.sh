#!/usr/bin/env bash
# Install only the dedicated Atelier cluster on a reviewed staging host.
set -euo pipefail
umask 077

fail() { printf '%s\n' "$1" >&2; exit 1; }

[[ $# == 1 && $1 == --apply ]] || fail "Usage: sudo bash scripts/bootstrap-atelier-postgres.sh --apply"
[[ $EUID == 0 && $(ps -p 1 -o comm=) == systemd ]] || fail "Requires an administrator on the Atelier Linux systemd host."
bin=/usr/lib/postgresql/16/bin
for tool in initdb postgres psql pg_isready; do
  [[ -x $bin/$tool ]] || fail "PostgreSQL 16 server and client tools must already be installed."
  "$bin/$tool" --version | awk '$NF ~ /^16\./ { ok=1 } / 16\./ { ok=1 } END { exit !ok }' ||
    fail "Unexpected PostgreSQL major version."
done
for tool in systemctl runuser useradd openssl ss flock; do
  command -v "$tool" >/dev/null || fail "A system dependency is missing: $tool."
done

base=/var/lib/hekmat-atelier-postgres
config=/etc/hekmat-atelier-postgres
data=$base/data
socket=/run/hekmat-atelier-postgres
service=hekmat-atelier-postgres.service
unit=/etc/systemd/system/$service
account=hekmat-pg
operator=hekmat_provision_worker
anchor=hekmat_atelier_anchor
sql=$(dirname -- "$(realpath -- "$0")")/atelier-provisioning-operator.sql
[[ -f $sql ]] || fail "The reviewed Atelier operator SQL is missing."

exec 9>/run/lock/hekmat-atelier-postgres-bootstrap.lock
flock -n 9 || fail "Another Atelier PostgreSQL bootstrap is running."
memory_kib=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)
disk_kib=$(df --output=avail -k /var/lib | awk 'NR==2 {print $1}')
printf 'preflight: available_memory_kib=%s available_disk_kib=%s cpus=%s\n' "$memory_kib" "$disk_kib" "$(nproc)"
[[ $memory_kib =~ ^[0-9]+$ && $disk_kib =~ ^[0-9]+$ ]] || fail "Unable to measure host resources."
(( memory_kib >= 1536 * 1024 && disk_kib >= 5 * 1024 * 1024 && $(nproc) >= 2 )) ||
  fail "Atelier cluster installation requires 1.5 GiB available memory, 5 GiB available disk and two CPUs."

for item in "$base" "$config" "$data" "$unit"; do
  [[ ! -L $item ]] || fail "Unexpected link at an Atelier installation path."
done
port_file=$config/port
if [[ -f $port_file && ! -L $port_file && $(stat -c '%u:%a' "$port_file") == 0:600 ]]; then
  [[ $(stat -c '%u:%a' "$config") == 0:700 ]] || fail "Unexpected Atelier configuration directory permissions."
  read -r port < "$port_file"
  [[ $port =~ ^554(3[2-9]|4[0-9])$ ]] || fail "Invalid recorded Atelier PostgreSQL port."
else
  [[ ! -e $config && ! -e $base && ! -e $unit ]] || fail "Existing cluster paths lack a valid installer record. Review manually."
  ! getent passwd "$account" >/dev/null || fail "Dedicated system account name is already in use."
  ! getent group "$account" >/dev/null || fail "Dedicated system group name is already in use."
  [[ $(systemctl show -p LoadState --value "$service") == not-found ]] || fail "Dedicated service name is already in use."
  listeners=$(ss -H -ltn | awk '{sub(/^.*:/,"",$4); print $4}')
  if command -v pg_lsclusters >/dev/null; then
    configured=$(pg_lsclusters --no-header | awk '{print $3}')
  else
    configured=
  fi
  port=
  for candidate in {55432..55449}; do
    if ! grep -Fxq "$candidate" <<< "$listeners"$'\n'"$configured"; then
      port=$candidate
      break
    fi
  done
  [[ -n $port ]] || fail "No free port in the dedicated Atelier PostgreSQL range."
  install -d -m 0700 "$config"
  printf '%s\n' "$port" > "$port_file"
fi

if ! getent passwd "$account" >/dev/null; then
  useradd --system --user-group --home-dir "$base" --shell /usr/sbin/nologin "$account"
fi
[[ $(getent passwd "$account" | cut -d: -f6-7) == "$base:/usr/sbin/nologin" &&
   $(id -gn "$account") == "$account" && $(id -Gn "$account") == "$account" ]] ||
  fail "Unexpected dedicated PostgreSQL system account."
install -d -o root -g "$account" -m 0750 "$base"
if [[ ! -f $data/PG_VERSION ]]; then
  install -d -o "$account" -g "$account" -m 0700 "$data"
  [[ -z $(ls -A "$data") ]] || fail "Incomplete data directory requires manual review."
  runuser -u "$account" -- "$bin/initdb" -D "$data" -U "$account" \
    --encoding=UTF8 --locale=C --auth-local=peer --auth-host=scram-sha-256 > /dev/null
  printf '%s\n' atelier-dedicated-v1 > "$config/cluster-id"
fi
[[ $(cat "$config/cluster-id") == atelier-dedicated-v1 &&
   $(cat "$data/PG_VERSION") == 16 &&
   $(stat -c '%U:%a' "$data") == "$account:700" ]] ||
  fail "Data directory does not match the recorded dedicated cluster."

# Root owns these settings. Refuse changes to an existing installation.
write_configuration() {
  local destination=$1 mode=$2 group=$3 temporary
  temporary=$(mktemp "$base/.configuration.XXXXXXXX")
  cat > "$temporary"
  if [[ -e $destination || -L $destination ]]; then
    if [[ -L $destination || $(stat -c '%U:%G:%a' "$destination") != "root:$group:$mode" ]] ||
       ! cmp -s "$temporary" "$destination"; then
      rm -f -- "$temporary"
      fail "Existing dedicated configuration differs: $destination."
    fi
  else
    install -o root -g "$group" -m "$mode" "$temporary" "$destination"
  fi
  rm -f -- "$temporary"
}
write_configuration "$base/pg_hba.conf" 640 "$account" <<EOF
local all $account peer
host all $account 127.0.0.1/32 reject
host all all 127.0.0.1/32 scram-sha-256
EOF
write_configuration "$base/postgresql.conf" 640 "$account" <<EOF
data_directory = '$data'
hba_file = '$base/pg_hba.conf'
listen_addresses = '127.0.0.1'
port = $port
unix_socket_directories = '$socket'
unix_socket_permissions = 0700
password_encryption = 'scram-sha-256'
max_connections = 24
shared_buffers = '64MB'
work_mem = '2MB'
maintenance_work_mem = '32MB'
max_wal_size = '256MB'
min_wal_size = '80MB'
log_statement = 'none'
EOF
write_configuration "$unit" 644 root <<EOF
[Unit]
Description=Dedicated PostgreSQL 16 for new Hakmat Atelier workspaces
After=network.target

[Service]
Type=exec
User=$account
Group=$account
RuntimeDirectory=hekmat-atelier-postgres
RuntimeDirectoryMode=0700
ExecStart=$bin/postgres -D $data -c config_file=$base/postgresql.conf
Restart=on-failure
RestartSec=5
TimeoutStopSec=90
KillSignal=SIGINT
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=$data
MemoryHigh=256M
MemoryMax=512M
CPUQuota=100%
TasksMax=64

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
[[ $(systemctl show -p FragmentPath --value "$service") == "$unit" ]] || fail "Unexpected service definition."
systemctl start "$service"
for (( attempt=0; attempt<30; attempt++ )); do
  "$bin/pg_isready" -h "$socket" -p "$port" -d postgres -q && break
  sleep 1
done
"$bin/pg_isready" -h "$socket" -p "$port" -d postgres -q || fail "Dedicated PostgreSQL did not reach readiness."
admin() { runuser -u "$account" -- "$bin/psql" -X -qAt -v ON_ERROR_STOP=1 -h "$socket" -p "$port" -d postgres "$@"; }
[[ $(admin -c 'SHOW data_directory') == "$data" && $(admin -c 'SHOW listen_addresses') == 127.0.0.1 ]] ||
  fail "Ready endpoint is not the expected dedicated cluster."
[[ $(admin -c "SELECT EXISTS (SELECT FROM pg_database WHERE datname='$anchor')") == t ]] ||
  admin -c "CREATE DATABASE $anchor ALLOW_CONNECTIONS false"
if [[ $(admin -c "SELECT to_regclass('public.hekmat_atelier_provisioning_anchor') IS NULL") == t ]]; then
  admin -c "REVOKE ALL ON DATABASE $anchor FROM PUBLIC; REVOKE ALL ON DATABASE template1 FROM PUBLIC;"
  admin -v "cluster_anchor=$anchor" -v "operator_role=$operator" < "$sql" >/dev/null
fi

credential=$config/operator.env
if [[ ! -e $credential && ! -L $credential ]]; then
  password=$(openssl rand -hex 32)
  tmp=$(mktemp "$config/.operator.XXXXXXXX")
  printf 'ATELIER_PROVISION_OPERATOR_URL=postgresql://%s:%s@127.0.0.1:%s/postgres\nATELIER_PROVISION_SCOPE=dedicated\nATELIER_PROVISION_CLUSTER_ANCHOR=%s\n' \
    "$operator" "$password" "$port" "$anchor" > "$tmp"
  mv -T -- "$tmp" "$credential"
  unset password
fi
[[ -f $credential && ! -L $credential && $(stat -c '%u:%a' "$credential") == 0:600 ]] ||
  fail "Unsafe dedicated credential file permissions."
IFS= read -r login < "$credential"
prefix="ATELIER_PROVISION_OPERATOR_URL=postgresql://$operator:"
suffix="@127.0.0.1:$port/postgres"
password=$(printf '%s' "$login" | cut -d: -f3 | cut -d@ -f1)
[[ $password =~ ^[0-9a-f]{64}$ && $login == "$prefix$password$suffix" ]] ||
  fail "Unexpected dedicated credential file format."
if [[ $(admin -c "SELECT rolpassword IS NULL FROM pg_authid WHERE rolname='$operator'") == t ]]; then
  # Only the dedicated peer administrator can execute this session. Keep SQL out of logs and argv.
  printf "SET log_min_error_statement=panic; SET log_statement='none'; ALTER ROLE %s PASSWORD '%s';\n" \
    "$operator" "$password" | admin >/dev/null 2>&1 || fail "Could not initialize the dedicated operator credential."
fi
result=$(PGPASSWORD=$password "$bin/psql" -X -qAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U "$operator" -d postgres -c "
  SELECT count(*) FROM public.hekmat_atelier_provisioning_anchor a JOIN pg_roles r ON r.rolname=a.operator_role
  WHERE a.cluster_anchor='$anchor' AND r.rolname=current_user AND r.rolcreatedb AND r.rolcreaterole
    AND NOT (r.rolsuper OR r.rolreplication OR r.rolbypassrls) AND r.rolconnlimit=4
    AND NOT EXISTS (SELECT FROM pg_database d, LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) acl
      WHERE d.datallowconn AND acl.grantee=0 AND acl.privilege_type='CONNECT');")
unset password login
[[ $result == 1 ]] || fail "Dedicated operator or database ACL verification failed."
systemctl enable "$service" >/dev/null
printf 'ready: dedicated PostgreSQL 16, loopback_port=%s, operator verified, credential file protected\n' "$port"
systemctl show "$service" -p MemoryCurrent -p CPUUsageNSec
