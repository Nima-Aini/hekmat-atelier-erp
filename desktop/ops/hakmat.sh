#!/bin/bash
# Run only after authorized staging rollout. No other unit is restarted.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
web=hekmat-atelier-legacy.service
job=hekmat-archive@hakmat
user=hekmat-at-legacy
base=/etc/hekmat
key=$base/keys/hakmat
dir=/var/lib/hekmat/hakmat/issued
drop=/etc/systemd/system/$web.d
conf=$base/archive/hakmat.env
live=/opt/hekmat-atelier-live/current
[[ $EUID = 0 && $(systemctl show "$web" -p User --value) = "$user" ]]
case ${1:-} in
rollback)
 failed=0
 systemctl disable --now "$job.timer" || failed=1
 systemctl stop "$job.service" || failed=1
 if [[ -f $drop/80-offline.conf ]]; then
   mv "$drop/80-offline.conf" "$drop/80-offline.disabled"
   systemctl daemon-reload
   systemctl restart "$web"
 fi
 exit "$failed";;
esac
[[ $(cat "$live/RELEASE_SHA") = "$(git rev-parse HEAD)" ]]
systemctl is-active --quiet "$web"
case ${1:-} in
keys)
 install -d -m755 "$base/keys" "$base/archive"
 node desktop/provision.mjs "$key"
 chown -R "$user:$user" "$key"
 ;;
prepare)
 # arguments: public root, enrollment cert, verified installer, Chromium, template dir
 [[ $# = 6 && -x $5 && -d $6 && $5 = /* && $6 = /* && ! -e $conf ]]
 [[ $(sha256sum "$4" | cut -d' ' -f1) = 3e43f96eabd6c1f8f3b9355e799901e79b28622cef827b00eaceb6f3d731ddd1 ]]
 [[ ! -e $base/pilot.env && ! -e $base/hakmat.cert && ! -e $base/root.pem ]]
 read -r -p 'Independent platform fingerprint (SHA256): ' approved
 [[ $approved =~ ^[0-9a-f]{64}$ ]]
 node --import tsx --input-type=module - "$2" "$3" "$key/sign.pem" "$approved" <<'JS'
import fs from 'node:fs';
import {createPublicKey,createPrivateKey} from 'node:crypto';
import {certificate,spki} from './src/lib/offlineTrust.ts';
import {digest} from './src/lib/offlinePackage.ts';
const [pub,cert,signer,pin]=process.argv.slice(2);
const root=createPublicKey(fs.readFileSync(pub));
const identity=certificate(fs.readFileSync(cert),root);
if(digest(spki(root))!==pin||pin==='6dab5520d81e909d33ee17034b3ec56ea29107e6d4d46e39b30c9e6eff5ee604'||identity.atelier!=='legacy'||identity.tenant!==digest(spki(createPublicKey(createPrivateKey(fs.readFileSync(signer))))))throw Error('Enrollment mismatch');
fs.writeFileSync('/etc/hekmat/root.pem',root.export({format:'pem',type:'spki'}),{flag:'wx',mode:0o644});
JS
 chmod 0644 "$base/root.pem"
 install -m644 "$3" "$base/hakmat.cert"
 install -d -m755 /opt/hekmat/installers
 install -d -m755 /opt/hekmat/installers/0.4.0
 install -m644 "$4" /opt/hekmat/installers/0.4.0/Hekmat-Atelier-Setup-Windows10-11-x64.exe
 install -d -m700 -o "$user" -g "$user" "$dir"
 install -d -m755 /opt/hekmat/hakmat
 [[ ! -e /opt/hekmat/hakmat/current ]]
 ln -s "$PWD" /opt/hekmat/hakmat/current
 runuser -u "$user" -- test -r "$PWD/desktop/archive.mjs"
 install -m644 desktop/ops/hekmat-archive.conf /etc/tmpfiles.d/
 systemd-tmpfiles --create /etc/tmpfiles.d/hekmat-archive.conf
 install -m644 desktop/ops/hekmat-archive@.* /etc/systemd/system/
 install -d -m755 "/etc/systemd/system/$job.service.d"
 printf '[Service]\nUser=%s\nGroup=%s\n' "$user" "$user" >"/etc/systemd/system/$job.service.d/identity.conf"
 env -u DATABASE_URL node --env-file=/etc/hekmat-atelier-live/legacy.env --input-type=module - "$conf" "$dir" "$5" "$6" <<'JS'
import fs from 'node:fs';
const [conf,dir,browser,templates]=process.argv.slice(2);
const url=new URL(process.env.DATABASE_URL);
if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname))throw Error("Expected local database");
const binding={HEKMAT_OFFLINE_LEGACY_DATABASE:decodeURIComponent(url.pathname.slice(1)),HEKMAT_OFFLINE_LEGACY_ROLE:decodeURIComponent(url.username),HEKMAT_OFFLINE_PDF_ARCHIVE:dir};
const encode=o=>Object.entries(o).map(([k,v])=>k+"="+JSON.stringify(v)).join("\n")+"\n";
fs.writeFileSync(conf,encode({...binding,DATABASE_URL:url.href,DB_DRIVER:"postgres",HEKMAT_CHROMIUM:browser,HEKMAT_ARCHIVE_ENABLED:"true",HEKMAT_ARCHIVE_FROM:new Date().toISOString(),ATELIER_OFFICIAL_TEMPLATE_DIR:templates}),{flag:"wx",mode:0o600});
fs.writeFileSync("/etc/hekmat/pilot.env",encode(binding),{flag:"wx",mode:0o600});
JS
 systemd-analyze verify /etc/systemd/system/hekmat-archive@.*
 systemctl daemon-reload
 systemctl start "$job.service"
 systemctl show "$job.service" -p Result -p MemoryPeak -p CPUUsageNSec
 ;;
activate)
 [[ $# = 2 && $2 = managers && -f $conf && -f /etc/hekmat/managers.enabled ]]
 systemctl is-active --quiet hakmat-copy.timer
 [[ $(systemctl show hakmat-copy.service -p Result --value) = success && -s /run/hakmat-only/password ]]
 [[ -s $dir/legacy/issued.json && ! -e $drop/80-offline.conf ]]
 pin=$(openssl pkey -pubin -in "$key/verify.pem" -outform DER | sha256sum | cut -d' ' -f1)
 cat >>"$base/pilot.env" <<SETTINGS
HEKMAT_OFFLINE_SIGNING_KEY_FILE=$key/sign.pem
HEKMAT_OFFLINE_FINGERPRINT=$pin
HEKMAT_TENANT_CERT=$base/hakmat.cert
HEKMAT_ROOT_PUBLIC_FILE=$base/root.pem
HEKMAT_INSTALLER_DIR=/opt/hekmat/installers/0.4.0
HEKMAT_SHA_0=3e43f96eabd6c1f8f3b9355e799901e79b28622cef827b00eaceb6f3d731ddd1
HEKMAT_OFFLINE_MANAGERS=true
HEKMAT_LEGACY_ACCEPTED=false
HEKMAT_OFFLINE_ENABLED=true
SETTINGS
 install -d -m755 "$drop"
 printf '[Service]\nEnvironmentFile=/etc/hekmat/pilot.env\n' >"$drop/80-offline.conf"
 systemctl daemon-reload
 if ! systemctl restart "$web" || ! systemctl is-active --quiet "$web" ||
    ! curl --retry 5 --retry-connrefused --retry-delay 2 --max-time 8 -fsS https://atlier.akmaofficial.ir/api/readiness | grep -Eq '"status"[[:space:]]*:[[:space:]]*"ready"' ||
    ! systemctl enable --now "$job.timer"; then
   bash desktop/ops/hakmat.sh rollback
   exit 1
 fi
 ;;
*) exit 2;;
esac
