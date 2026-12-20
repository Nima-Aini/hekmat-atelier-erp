#!/bin/bash
# One-time, host-wide dedicated-workspace policy. Never touches hakmat-copy.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $EUID = 0 ]]
flag=/etc/hekmat/managers.enabled
prefix=/opt/hekmat-atelier-live
job=hekmat-fleet
case "$1" in
stop)
 if [[ -f $flag ]]; then mv "$flag" "$flag.disabled"; fi
 systemctl disable --now "$job-archive.timer" "$job-backup.timer"
 exit;;
esac
[[ $(cat "$prefix/current/RELEASE_SHA") = "$(git rev-parse HEAD)" ]]
[[ "$(stat -c %u "$PWD")" = 0 && "$PWD" = /opt/hekmat/* ]]
git diff --exit-code HEAD -- desktop scripts src
[[ -s /etc/hekmat/root.pem && -s /run/hakmat-only/password ]]
systemctl is-active --quiet hakmat-copy.timer
case "$1" in
install)
 [[ ! -e $flag ]]
 [[ -r desktop/node_modules/playwright-core/index.mjs && -d node_modules/tsx ]]
 for action in archive backup; do
   every='OnUnitInactiveSec=6min'
   if [[ $action = backup ]]; then every='OnCalendar=*-*-* 04:15:00 Asia/Tehran'; fi
   service=/etc/systemd/system/$job-$action
   cat >"$service.service" <<EOF
[Unit]
Description=Sequential atelier $action
[Service]
Type=oneshot
WorkingDirectory=$PWD
ExecStart=/usr/bin/flock -w 180 /run/hekmat-archive.lock $prefix/node $PWD/desktop/ops/fleet.mjs $action
UMask=0077
CPUQuota=35%
MemoryMax=420M
Nice=15
TimeoutStartSec=25min
LimitCORE=0
PrivateTmp=yes
ProtectHome=yes
NoNewPrivileges=yes
IPAddressDeny=any
EOF
   cat >"$service.timer" <<EOF
[Timer]
OnActiveSec=90s
$every
RandomizedDelaySec=45
[Install]
WantedBy=timers.target
EOF
 done
 systemctl daemon-reload
 systemctl start "$job-archive.service"
 systemctl start "$job-backup.service"
 systemctl enable --now "$job-archive.timer" "$job-backup.timer"
 ;;
enable)
 for action in archive backup; do
   systemctl is-active --quiet "$job-$action.timer"
   [[ $(systemctl show "$job-$action.service" -p Result --value) = success ]]
 done
 [[ $2 = APPROVED ]]
 install -m644 /dev/null "$flag"
 ;;
*) exit 2;;
esac
