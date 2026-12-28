#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $EUID == 0 && -f .env ]] || { echo "Run as administrator from the staging checkout."; exit 1; }
noninteractive=false
if [[ $# == 2 && $1 == --stdin && $2 == atelier-staging-acceptance && ! -t 0 ]]; then
  shift
  noninteractive=true
fi
[[ $# == 1 && ( -t 0 || $noninteractive == true ) ]] || { echo "Supply the platform username in a terminal."; exit 1; }
config=/etc/hekmat-atelier-live
[[ ! -L $config ]]
install -d -o root -g root -m 0700 "$config"
work=$(mktemp -d "$config/.platform.XXXXXXXX")
trap 'rm -f -- "$work/platform.env" "$work/operator-scope.env" "$work/legacy.env"; rmdir -- "$work"' EXIT
if [[ $noninteractive == true ]]; then
  node --import tsx scripts/atelier-platform-admin-config.ts "$1" "$work/platform.env"
else
  read -r -s -p 'Platform administrator password (at least 16 characters): ' platform_password
  printf '\n'
  printf '%s\n' "$platform_password" | node --import tsx scripts/atelier-platform-admin-config.ts "$1" "$work/platform.env"
  unset platform_password
fi
ATELIER_CONFIG_WORK="$work" node <<'JS'
const fs = require("node:fs");
const path = require("node:path");
const env = require("dotenv").parse(fs.readFileSync(".env"));
const db = new URL(env.DATABASE_URL);
const name = decodeURIComponent(db.pathname.slice(1));
if (!["127.0.0.1","localhost","[::1]"].includes(db.hostname) ||
    !["postgres:","postgresql:"].includes(db.protocol) || !db.username || !db.password || db.search || db.hash ||
    !/^[a-z][a-z0-9_]{0,62}$/.test(name) ||
    env.BACKUP_LOCAL_PATH !== "/var/backups/hekmat-atelier" ||
    env.ATELIER_OFFICIAL_TEMPLATE_DIR) throw new Error("Legacy staging configuration differs from the reviewed scope.");
const work = process.env.ATELIER_CONFIG_WORK;
function encode(name, value) {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name) || /[\u0000\r\n]/.test(value)) throw new Error("Unsupported service environment field.");
  return name + '="' + value.replaceAll("\\", "\\\\").replaceAll('"', '\\"') + '"\n';
}
fs.appendFileSync(path.join(work,"platform.env"), encode("DATABASE_URL", env.DATABASE_URL) + "PLATFORM_ADOPT_LEGACY=true\n");
fs.writeFileSync(path.join(work,"operator-scope.env"), "ATELIER_PROVISION_LEGACY_DATABASE=" + name + "\n", { mode: 0o600 });
const excluded = /^(PLATFORM_|ATELIER_GATEWAY_|ATELIER_PROVISION_|ATELIER_SLOT_|NODE_OPTIONS$|NODE_PATH$|LD_|PORT$|HOSTNAME$|GIT_SHA$|ATELIER_WORKSPACE_ID$)/;
const legacy = Object.entries(env).filter(([key]) => !excluded.test(key)).map(([key,value]) => encode(key,value)).join("");
fs.writeFileSync(path.join(work,"legacy.env"), legacy, { mode: 0o600 });
JS
for file in platform.env legacy.env operator-scope.env; do
  [[ ! -L $config/$file ]] || { echo "Untrusted service configuration path."; exit 1; }
  mv -Tf "$work/$file" "$config/$file"
done
if systemctl is-active --quiet hekmat-atelier-platform.service; then
  systemctl restart hekmat-atelier-platform.service
fi
printf 'Protected platform and legacy configuration prepared.\n'
