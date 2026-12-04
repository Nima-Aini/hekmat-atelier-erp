#!/usr/bin/env bash
# Runs against the dedicated cluster bootstrapped on the disposable GitHub runner.
set -euo pipefail
umask 077
[[ ${CI:-} == true && ${GITHUB_ACTIONS:-} == true ]] || { echo "Disposable CI runner required."; exit 1; }
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export ATELIER_PROVISION_STATE=$scratch
export ATELIER_PROVISION_LEGACY_DATABASE=hekmat_legacy_ci_absent
# The bootstrap script creates this file exclusively for the ephemeral cluster.
set -a
source <(sudo cat /etc/hekmat-atelier-postgres/operator.env)
set +a
provision() { node --import tsx scripts/atelier-provision.ts "$@"; }
provision drill-alpha 'آتلیه آزمایشی اول' 3131
provision drill-beta 'آتلیه آزمایشی دوم' 3132
provision drill-alpha 'آتلیه آزمایشی اول' 3131
# Model an interrupted worker after migrations but before publishing its completion marker.
mv -- "$scratch/drill-beta/provisioned.json" "$scratch/drill-beta/intent.json"
provision drill-beta 'آتلیه آزمایشی دوم' 3132
test -f "$scratch/drill-beta/provisioned.json"
test ! -e "$scratch/drill-beta/intent.json"
node --import tsx scripts/dedicated-atelier-postgres-drill.ts
