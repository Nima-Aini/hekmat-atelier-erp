#!/usr/bin/env bash
set -euo pipefail
set +x

if [[ ${EUID} -ne 0 ]]; then
  echo "Run as the staging host operator with privileges to create an isolated local PostgreSQL role and database." >&2
  exit 1
fi
if [[ -n ${DATABASE_URL:-} || -n ${TEST_DATABASE_URL:-} || -n $(git status --porcelain) ]]; then
  echo "Use a fresh temporary clone with no inherited database configuration." >&2
  exit 1
fi
for file in .env .env.local .env.production .env.production.local; do
  if [[ -e "$file" ]]; then
    echo "Refusing to load an existing dotenv file: $file" >&2
    exit 1
  fi
done
if [[ -z ${GEMINI_API_KEY:-} ]]; then
  read -r -s -p "Gemini test key (hidden): " GEMINI_API_KEY
  printf '\n'
fi
: "${GEMINI_API_KEY:?A live Gemini test key is required.}"
if (( $(node -p 'Number(process.versions.node.split(".")[0])') < 22 )); then
  echo "Node.js 22 or later is required." >&2
  exit 1
fi

umask 077
scratch=$(mktemp -d "${TMPDIR:-/tmp}/atelier-gemini-XXXXXXXX")
suffix=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(8).toString("hex"))')
database="atelier_ux_${suffix}"
password=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')
[[ "$database" =~ ^atelier_ux_[a-f0-9]{16}$ ]] || exit 1

pg() { runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 "$@"; }
role_created=0
database_created=0
server_pid=
cleanup() {
  if [[ -n "$server_pid" ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  if [[ "$database_created" == 1 ]]; then
    pg -d postgres -c "DROP DATABASE \"$database\" WITH (FORCE)" || echo "Disposable database cleanup required: $database" >&2
  fi
  if [[ "$role_created" == 1 ]]; then
    pg -d postgres -c "DROP ROLE \"$database\"" || echo "Disposable role cleanup required: $database" >&2
  fi
  printf 'Evidence directory: %s\n' "$scratch"
}
trap cleanup EXIT

npm ci --no-audit --no-fund
npm install --prefix "$scratch/browser" playwright@1.62.1 --no-audit --no-fund
node "$scratch/browser/node_modules/playwright/cli.js" install chromium
pg -d postgres <<SQL
CREATE ROLE "$database" LOGIN PASSWORD '$password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
SQL
role_created=1
pg -d postgres -c "CREATE DATABASE \"$database\" OWNER \"$database\""
database_created=1

export APP_ENV=test DB_DRIVER=postgres SECURE_COOKIES=false RESTORE_ALLOW_ACTIVATION=false
export DATABASE_URL="postgresql://$database:$password@127.0.0.1:5432/$database"
export GEMINI_MODEL="${GEMINI_MODEL:-gemini-3.1-flash-lite}" GEMINI_API_KEY
export AUTH_SECRET="$password" INITIAL_ADMIN_USERNAME=ux_admin INITIAL_ADMIN_PASSWORD="$password"
export UX_ADMIN_USERNAME="$INITIAL_ADMIN_USERNAME" UX_ADMIN_PASSWORD="$INITIAL_ADMIN_PASSWORD" UX_DISPOSABLE_DATABASE=true
export PLAYWRIGHT_MODULE_PATH="$scratch/browser/node_modules/playwright" BACKUP_LOCAL_PATH="$scratch/backups"
unset AI_TEST_GEMINI_URL POSTGRES_ADMIN_URL RESTORE_TARGET_DATABASE_URL
npm run build
port=$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
export UX_BASE_URL="http://127.0.0.1:$port"
node node_modules/next/dist/bin/next start -H 127.0.0.1 -p "$port" > "$scratch/server.log" 2>&1 &
server_pid=$!
for attempt in $(seq 1 60); do
  kill -0 "$server_pid"
  if curl -fsS "$UX_BASE_URL/api/health" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "$UX_BASE_URL/api/health" >/dev/null
printf 'AI_BROWSER_CANDIDATE_SHA=%s\n' "$(git rev-parse HEAD)"
node scripts/ux-browser-smoke.mjs 2>&1 | tee "$scratch/browser.log"
grep -Fx 'AI_BROWSER_PROVIDER=live_gemini' "$scratch/browser.log"
printf 'AI_LIVE_E2E=passed\n'
