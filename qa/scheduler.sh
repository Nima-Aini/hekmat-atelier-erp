#!/bin/bash
set -euo pipefail
umask 077
trap 'echo "STOP line $LINENO, no deployment"' ERR
rev=4649359f1bf53fe9bc71cf16fa63e8f01fff2ce1
old=b3bdadeef6b93257a0e05d567f66dc2f52a2f19c
live=/opt/hekmat-atelier-live
fleet=/opt/hekmat/managers-$old
repo=/var/www/hekmat-atelier-erp
[[ $EUID = 0 && $(cat "$live/current/RELEASE_SHA") = "$old" && $(git -C "$repo" rev-parse HEAD) = "$old" ]]
[[ ! -e /etc/hekmat/managers.enabled && ! -L /etc/hekmat/managers.enabled ]]
echo "DEPLOYED $old, GLOBAL OFF"
export TZ=UTC
for location in /var/backups/hekmat-manager/desktop-test /var/backups/hakmat-only; do
  newest=$(find "$location" -maxdepth 1 -type f -name "hakmat-*.hkb" -size +0c -printf "%T+ %s\n" |sort |tail -1)
  echo "$location latest UTC and bytes ${newest:-MISSING}"
done
check(){
 for site in https://atlier.akmaofficial.ir/api/readiness https://atlier.akmaofficial.ir/platform https://akmaofficial.ir/ https://pakhshpanel.ir/; do
   code=$(curl -sSL --proto '=https' --max-redirs 3 --max-time 12 -o /dev/null -w '%{http_code}' "$site")
   echo "$site $code"; [[ $code == 200 ]]
 done
}
check
for t in hakmat-copy hekmat-fleet-archive hekmat-fleet-backup;do
 systemctl is-active --quiet "$t.timer"
 [[ $(systemctl show -p Result --value "$t.service") == success ]]
done
db=/root/HEKMAT-040-Databases-20261221-110545.tar.gpg
[[ -s "$db" && -s /run/hakmat-only/password ]]
stat -c "DB backup UTC %y bytes %s" "$db"
if [[ $(find /var/lib/hekmat-atelier-live/state /var/lib/hekmat-atelier-live/slots -type f -newermt '2026-12-21 12:09:21 UTC' -print -quit) ]];then echo "STATE CHANGED SINCE SUPPLEMENT, REVIEW";fi
echo '3e43f96eabd6c1f8f3b9355e799901e79b28622cef827b00eaceb6f3d731ddd1  /root/hekmat-040/Hekmat-Atelier-Setup-Windows10-11-x64.exe'|sha256sum -c -
[[ -e /run/hekmat-archive.lock && -x /usr/lib/postgresql/16/bin/initdb ]]
(( $(df -Pm /opt|awk 'END{print $4}') >= 3800 && $(awk '/MemAvailable:/{print $2}' /proc/meminfo) >= 1536000 ))
echo "Disk MiB, RAM KiB"; df -Pm /opt |tail -1; grep MemAvailable /proc/meminfo
if [[ -f /run/systemd/system/hekmat-atelier-runtime@2.service.d/85-desktop-test.conf ]];then echo 'OLD PILOT BIND PRESENT';fi
if [[ -e /var/lib/hekmat-atelier-live/state/operator-request.pub ]];then echo 'PAIRING PUBLIC FILE PRESENT';else echo 'PAIRING NOT YET AVAILABLE';fi
name=hkqa$(openssl rand -hex 6)
[[ ! -e /var/lib/$name && ! -L /var/lib/$name && ! -e /var/lib/private/$name && ! -L /var/lib/private/$name ]]
(( $(df -Pm /var/lib|awk 'END{print $4}') >= 3800 ))
work=$(mktemp -d /opt/hekmat/qa040-XXXXXXXX)
cleanup(){
 systemctl stop "$name.timer" "$name.service" 2>/dev/null || true
 if ! systemctl is-active --quiet "$name.timer" && ! systemctl is-active --quiet "$name.service";then
  [[ $work =~ ^/opt/hekmat/qa040-[a-zA-Z0-9]{8}$ && ! -L $work ]] && rm -rf --one-file-system -- "$work"
  if [[ $name =~ ^hkqa[0-9a-f]{12}$ && $(readlink -f "/var/lib/$name") == "/var/lib/private/$name" && ! -L /var/lib/private/$name ]]; then
    rm -rf --one-file-system -- "/var/lib/private/$name"
    if [[ -L /var/lib/$name ]];then unlink "/var/lib/$name";fi
  fi
 fi
}
trap cleanup EXIT
trap "exit 1" HUP INT TERM
git -C "$repo" archive "$rev" src desktop package.json tsconfig.json |tar -x -C "$work"
cd "$work"
ln -s "$(realpath "$fleet/node_modules")" node_modules
ln -s "$(realpath "$fleet/desktop/node_modules")" desktop/node_modules
mkdir templates
echo "3c51ccb58ffdbf34259162c42ff9b20f58f82351ba51bb31bc12e66566dc84d9  /root/hekmat-040/1.jpg" |sha256sum -c -
echo "35979479fa4f22bc69f1098e156eda42f4844a24db2c5c791d2f6e7f1cb8cec7  /root/hekmat-040/2.jpg" |sha256sum -c -
for i in 1 2;do cp "/root/hekmat-040/$i.jpg" templates/;done
"$live/node" -e 'const p=JSON.parse(require("fs").readFileSync("/etc/hekmat/archive/hakmat.env","utf8").match(/^HEKMAT_CHROMIUM=(.+)$/m)[1]);if(!/^\/[a-zA-Z0-9_./-]+$/.test(p))throw Error();console.log(p)' >chrome.path
[[ -x $(cat chrome.path) ]]
cat >worker.sh <<'WORKER'
#!/bin/bash
set -euo pipefail
umask 077
export PATH=/opt/hekmat-atelier-live:/usr/lib/postgresql/16/bin:/usr/bin:/bin
export QA_DIR=$(realpath "$STATE_DIRECTORY")
export HOME=$QA_DIR
export DB_DRIVER=postgres ATELIER_WORKSPACE_ID=proof040
export ATELIER_OFFICIAL_TEMPLATE_DIR=$PWD/templates HEKMAT_OFFLINE_PDF_ARCHIVE=$QA_DIR/issued
export HEKMAT_ARCHIVE_ENABLED=true HEKMAT_ARCHIVE_MIB=32
export HEKMAT_CHROMIUM=$(cat chrome.path)
[[ $QA_DIR =~ ^/var/lib/(private/)?hkqa[0-9a-f]{12}$ && $UID != 0 && ! -L $QA_DIR ]]
[[ ! -e $QA_DIR/complete && ! -e $QA_DIR/failed ]] || exit 0
trap 'touch "$QA_DIR/failed"' ERR
if [[ ! -d $QA_DIR/pg ]];then
  openssl rand -hex 32 >"$QA_DIR/pw"
  initdb -D "$QA_DIR/pg" -U proofadmin -E UTF8 --locale=C --pwfile="$QA_DIR/pw" -A scram-sha-256 >/dev/null
  date -u +%FT%TZ >"$QA_DIR/from"
fi
export DATABASE_URL="postgres://proofreader:$(cat "$QA_DIR/pw")@127.0.0.1:55398/desktopqa"
export HEKMAT_ARCHIVE_FROM=$(cat "$QA_DIR/from")
pg_ctl -D "$QA_DIR/pg" -l "$QA_DIR/log" -o "-h 127.0.0.1 -p 55398 -k '' -c shared_buffers=16MB -c max_connections=18" start
trap 'pg_ctl -D "$QA_DIR/pg" -m fast stop' EXIT
if [[ ! -e $QA_DIR/approved ]]; then
 node --import tsx prepare.cjs
 touch "$QA_DIR/approved"
 exit 0
fi
node --import tsx desktop/archive.mjs
node <<'NODE'
const fs=require('fs'),c=require('crypto'),a=require('assert/strict')
const q=process.env.QA_DIR,dir=q+'/issued/ws-proof040/',idx=fs.readFileSync(dir+'issued.json'),rows=JSON.parse(idx)
a.equal(rows.length,1)
const doc=rows[0];a.equal(doc.atelier,'ws-proof040');a.equal(String(doc.serial),'1101')
a.equal(fs.readdirSync(dir).filter(x=>x.endsWith('.pdf')).length,1)
const file=dir+doc.sha256+'.pdf',pdf=fs.readFileSync(file),sha=b=>c.createHash('sha256').update(b).digest('hex')
a.equal(sha(pdf),doc.sha256);a(pdf.toString('ascii',0,5)==='%PDF-')
const pages=[...pdf.toString('latin1').matchAll(/\/MediaBox\s*\[0\s+0\s+([.\d]+)\s+([.\d]+)\]/g)]
a.equal(pages.length,2)
for(const [,w,h] of pages)a(Math.abs(w-842)<2&&Math.abs(h-1191)<2)
const sig=[doc.sha256,sha(idx),fs.statSync(file).mtimeMs].join(' ')
if(!fs.existsSync(q+'/first'))fs.writeFileSync(q+'/first',sig)
else {a.equal(sig,fs.readFileSync(q+'/first','utf8'));fs.writeFileSync(q+'/complete',doc.sha256)}
NODE

WORKER
cat >prepare.cjs <<'PREPARE'
const fs=require('node:fs'),{Client}=require('pg'),{randomUUID}=require('node:crypto'),assert=require('node:assert/strict')
const root=process.cwd(),url=process.env.DATABASE_URL
const id='proof040',role='proofreader',database='desktopqa'
assert.equal(new URL(url).host,'127.0.0.1:55398')
assert.equal(new URL(url).username,role)
assert.equal(process.env.ATELIER_WORKSPACE_ID,id)
;(async()=>{
 const p=new URL(url)
 p.username='proofadmin';p.pathname='/postgres'
 const a=new Client({connectionString:p.href});await a.connect()
 assert.equal((await a.query('show data_directory')).rows[0].data_directory,fs.realpathSync(process.env.QA_DIR+'/pg'))
 assert(/^[a-f0-9]{64}$/.test(p.password))
 await a.query("CREATE ROLE proofreader LOGIN PASSWORD '"+p.password+"'")
 await a.query("CREATE DATABASE desktopqa")
 await a.end()
 p.pathname='/desktopqa'
 const t=new Client({connectionString:p.href});await t.connect()
 await t.query("CREATE TABLE public.platform_workspace_binding(singleton boolean primary key,workspace_id text); INSERT INTO public.platform_workspace_binding VALUES(true,'proof040'); GRANT SELECT ON public.platform_workspace_binding TO proofreader; GRANT USAGE,CREATE ON SCHEMA public TO proofreader")
 await t.end()
 const {migrateDatabase}=require(root+'/src/db/migrate.ts')
 const {db,pool}=require(root+'/src/db/index.ts'),{accounts}=require(root+'/src/db/schema.ts')
 await migrateDatabase()
 const {initializeWorkspaceAdmin}=require(root+'/src/services/platformWorkspaceAccounts.ts')
 await initializeWorkspaceAdmin({admin:'qa',workspaces:[{id,role,database,databaseUrl:url,label:'QA'}]},id,{username:'synthetic',password:randomUUID(),mobile:'09000000001',name:'مدیر آزمایشی'})
const {getAtelierConfig,saveAtelierConfig,createPendingContract,approveContract}=require(root+"/src/services/studio/finalWorkflow.ts");
const {toJalaliDate}=require(root+"/src/lib/dateUtils.ts");
const actor={employeeId:(await pool.query("select employee_id from employee_accounts where username='synthetic'")).rows[0].employee_id,employeeName:"مدیر آزمایشی",permissions:new Set(["*"])};
const projectTypeId=(await pool.query("select id from studio_project_types where code='wedding'")).rows[0].id;
const [account]=await db.insert(accounts).values({code:'QA-'+randomUUID(),name:"صندوق آزمایشی",type:"cash"}).returning();
await saveAtelierConfig(actor,{...await getAtelierConfig(),identity:{name:"آتلیه آزمایشی",officialManager:"مدیر نمونه",address:"فردیس، خیابان نمونه",phone:"02600000000"},contract:{officialStart:"1101",officialEnd:"1120"}});
const details={eventType:"عقد",eventEnd:"16:00",venueAddress:"فردیس، تالار نمونه",venuePhone:"02600000000",relativeAddress:"فردیس، خیابان آزمایشی",relativeMobile:"09000000109",photoStaff:"خانم",photoOrder:"آلبوم و پرتره",photoPrice:"6000000",photoDetails:"چاپ آلبوم و ده قطعه عکس",videoStaff:"آقا",videoPrice:"4000000",videoEvent:"مراسم آزمایشی",cameraFormat:"4K",cameraCount:"۲",outputFormat:"MP4",extras:"تصویربرداری و تدوین فیلم مراسم • تخفیف ۵۰۰٬۰۰۰ تومان • صرفاً نمونه آزمایشی",overtime:"0",firstMethod:"نقدی",secondMethod:"واریز",balanceMethod:"انتقال بانکی",balanceDate:toJalaliDate(new Date("2027-01-25T10:00:00.000Z"))};
for(let i=0;i<1;i++){
const customerName=["آزمون بایگانی جدید","رضا بهرامی","ندا سهرابی","آرمان زمانی","نازنین حسینی","مریم مرادی"][i];
if((await pool.query("select id from customers where name=$1",[customerName])).rowCount)continue;
const a=await createPendingContract(actor,{idempotencyKey:randomUUID(),projectTypeId,customerName,mobile:"0900000010"+i,customerDetails:{address:"کرج، خیابان آزمایشی"},contractDate:new Date("2026-12-10T10:00:00.000Z"),programDate:new Date("2026-12-"+(28+i)+"T08:30:00.000Z"),executionLocation:"تالار نمونه",items:[{title:"عکاسی مراسم و آلبوم",unitPrice:6500000},{title:"فیلم‌برداری مراسم",unitPrice:4000000}],discountAmount:500000,officialDetails:details,proposedPaymentPlan:{expectedDeposit:"5000000.00",dueDates:["2026-12-29T08:30:00.000Z","2027-01-25T10:00:00.000Z"]}});
if(i>=4)continue;
const b=await approveContract(actor,a.id,{expectedRevision:a.updatedAt.toISOString(),receipt:{amount:"5000000.00",accountId:account.id,method:"cash"}});
assert.equal(String(b.officialSerial),"1101");
}
await pool.end()})().catch(e=>{console.error("Synthetic approval failed",e.code||e.name);process.exit(1)})

PREPARE
find . -type d -exec chmod 755 {} +
find . -type f -exec chmod 644 {} +
exec 9</run/hekmat-archive.lock
flock -w 30 9
systemd-run --quiet --unit="$name" --on-active=3s --on-unit-inactive=12s --timer-property=AccuracySec=1s --working-directory="$work" \
 -p DynamicUser=yes -p StateDirectory="$name" -p StateDirectoryMode=0700 \
 -p LimitCORE=0 -p PrivateNetwork=yes -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p NoNewPrivileges=yes \
 -p 'InaccessiblePaths=/var/lib/hekmat-atelier-live /etc/hekmat /var/backups -/etc/hekmat-atelier-live' \
 -p MemoryMax=768M -p MemoryHigh=600M -p CPUQuota=50% -p Nice=14 -p TasksMax=160 -p RuntimeMaxSec=90s \
 /bin/bash "$work/worker.sh"
for i in {1..70};do
 sleep 2
 [[ ! -e /var/lib/$name/failed && $(systemctl show "$name.service" -p Result --value) == success ]] || break
 if [[ -f /var/lib/$name/complete && $(systemctl show "$name.service" -p ActiveState --value) == inactive ]];then break;fi
done
systemctl show "$name.service" -p Result -p CPUUsageNSec -p MemoryPeak
journalctl -u "$name.service" --no-pager -o cat | grep '^{"archived":' || true
[[ -f /var/lib/$name/complete && ! -L /var/lib/$name/complete && ! -f /var/lib/$name/failed && $(systemctl show "$name.service" -p Result --value) == success ]] || { journalctl -u "$name.service" --no-pager -n 25 -o cat |grep -E 'Archive unavailable|Synthetic approval failed|Error:|^Migration completed|^Running database|oom-kill'|cut -c1-90 || true;exit 1; }
hash=$(head -c 64 "/var/lib/$name/complete")
[[ $hash =~ ^[0-9a-f]{64}$ ]]
systemctl stop "$name.timer"
flock -u 9
echo "SYSTEMD ARCHIVE A3x2 AND DUPLICATE CHECK OK $hash"
check
echo 'NO MERGE OR POLICY CHANGE'
