# نسخهٔ مشترک مدیران آتلیه

کد ۰٫۳٫۰ دسکتاپ و طرح پایگاه تغییری ندارند. مدیر فعال از نقش admin در حساب آتلیه و نشست معتبر همان پایگاه تعیین می‌شود. در پنل پیش از فعال‌سازی، فهرست نقش‌های مدیر را مرور کنید. حساب مرکزی و منشی خروجی ندارند. با تغییر مدیر نیازی به عملیات سرور نیست. ابطال نشست جلوی خروجی آینده را می‌گیرد. بسته‌ها و چاپ قبلی از راه دور پس گرفته نمی‌شوند.

## ثبت هر آتلیه

در مدیریت مرکزی آتلیه و مدیر را بسازید. پس از فعال شدن، «گواهی نسخه ویندوز» را بزنید و درخواست عمومی را با همان نام ذخیره کنید. در صورت ثبت قبلی کلید عوض نمی‌شود. تطبیق شناسه و اثر انگشت درخواست با مسیر مستقل مورد اعتماد مالک ضروری است. برای یک شناسه، کلید دیگری را امضا نکنید. یک بار روی میزبان امضای آفلاین با کد و وابستگی‌های مورد اعتماد قبلی اجرا کنید. فایل درخواست در ریشهٔ پروژه باشد.

~~~bash
read -rp 'Workspace (ws-...): ' ID
read -rp 'Independent public SHA256: ' PIN
node --import tsx scripts/sign-request.mjs /srv/owner-offline/platform/sign.pem "$ID.json" "$ID" "$PIN"
~~~

فقط گواهی عمومی خروجی را در پنجرهٔ همان آتلیه وارد کنید. ریشهٔ خصوصی به سرور یا مرورگر منتقل نشود. برای پایگاه قدیمی گواهی فعلی حفظ می‌شود. قالب را در تنظیمات همان آتلیه نصب کنید. اولین اجرای موفق بایگانی و پشتیبان و بازیابی، در صورت روشن بودن سیاست مدیران، باعث بارگذاری مجدد وب همان آتلیه می‌شود. ممکن است تا شب طول بکشد. پس از ۳۶ ساعت بدون رسید پشتیبان، دسترسی اسلات بسته می‌شود. کلید آتلیه در وضعیت خصوصی اپراتور و فایل محدود همان اسلات نگهداری می‌شود. اسلات‌ها را بین مشتریان بازتخصیص ندهید. سقف فعلی دو اسلات و پایگاه قدیمی است.

## استقرار یک‌باره، فقط پس از پذیرش و انتشار مجاز

قبل از ادغام، نسخهٔ فعلی پایگاه، کاتالوگ، سلامت نسخهٔ رمز‌شده و کپی مستقل را کنترل کنید. شاخهٔ مقصد با ادغام خودکار منتشر می‌شود. اگر مسیرهای اولیه تغییر کرده‌اند توقف کنید. تا تأیید آزمون و سیاست حفاظت، فقط آتلیهٔ ساختگی را امضا کنید. زمان‌بندی از زمان صدور گواهی اسناد جدید تأییدشده را پردازش می‌کند. مسیر قبلی و کلیدها را تغییر ندهید. دستورها از نصب موجود استفاده می‌کنند.

~~~bash
(
set -euo pipefail
export PATH=/opt/hekmat-atelier-live:$PATH
cd /var/www/hekmat-atelier-erp
REV=$(cat /opt/hekmat-atelier-live/current/RELEASE_SHA)
test "$(git rev-parse HEAD)" = "$REV"
test -f desktop/ops/managers.sh
test -s /run/hakmat-only/password
test -s /etc/hekmat/root.pem
test -r /opt/hekmat/hakmat/current/desktop/node_modules/playwright-core/index.mjs
systemctl is-active hakmat-copy.timer
df -h /var/backups /var/lib
D=/opt/hekmat/managers-$REV
test ! -e "$D"
umask 022
git clone --local --no-hardlinks --no-checkout . "$D"
cd "$D"
git checkout --detach "$REV"
chmod 700 .git
ln -s "$(realpath /opt/hekmat-atelier-live/current)/node_modules" node_modules
ln -s "$(realpath /opt/hekmat/hakmat/current/desktop/node_modules)" desktop/node_modules
bash desktop/ops/managers.sh install
)
~~~

~~~bash
systemctl list-timers 'hekmat-fleet*' 'hakmat-copy*'
journalctl -u hekmat-fleet-archive -u hekmat-fleet-backup -n 25 --no-pager
systemctl show hekmat-fleet-backup -p MemoryPeak -p CPUUsageNSec -p Result
df -h /var/lib /var/backups
~~~

بعد از بررسی بازیابی و دریافت فایل معتبر خارج از سرور، کنترل دیسک، ارزیابی نتیجهٔ تست با دادهٔ ساختگی و مجوز فعال‌سازی، یک بار دستور زیر را اجرا کنید. دستور آخر فقط برای پایگاه قدیمی است. این کار وب آن را دوباره راه‌اندازی می‌کند. از pilot.sh قبلی استفاده نکنید.

~~~bash
cd "/opt/hekmat/managers-$(cat /opt/hekmat-atelier-live/current/RELEASE_SHA)" &&
bash desktop/ops/managers.sh enable APPROVED &&
bash desktop/ops/hakmat.sh activate managers
~~~

## پذیرش و نگهداری

با دو مدیر، دریافت نصاب مشترک از «نسخه ویندوز»، انتخاب بازه و رمز مستقل، تطبیق اصل PDF و ورود به دو پروفایل جدا، رد منشی و مدیر مرکزی و نشست لغوشده و رویداد OFFLINE_EXPORT را کنترل کنید. هر رایانهٔ جدید یک بار به ثبت ریشهٔ عمومی توسط مدیر دستگاه با register-root.ps1 نیاز دارد. ویندوز ۷ آزمایشی است و عرضهٔ عملیاتی آن خاموش می‌ماند.

یک گذر ترتیبی هر ۶ تا ۷ دقیقه، تا پنج سند برای هر آتلیه، ۱۵۰ ثانیه و ۷۶۸ MiB و ۵۰ درصد یک هسته برای مرورگر با sandbox در نظر گرفته شده است. در ۸۰ درصد از ۲۵۶ MiB هر آتلیه یا پیش از ۲۰۰۰ سند و ۵۱۲ KiB فهرست، ظرفیت را بازبینی کنید. در کمتر از ۳ GiB آزاد ثبت آتلیهٔ جدید را متوقف کنید. این اعداد سقف طراحی هستند.

پشتیبان ساعت ۴:۱۵ تهران در /var/backups/hekmat-manager/<id>/ با دو نسخهٔ محلی، کنترل GCM با نمک تازه و شناسهٔ آتلیه و بازیابی مقایسه‌ای اولیه نگهداری می‌شود. رمز پشتیبان مشترک از /run/hakmat-only/password خوانده می‌شود و بعد از ریبوت طبق روال قبلی باید باز شود. حفاظت از این رمز برای همهٔ نسخه‌ها ضروری است. نسخه شامل کلید همان آتلیه، گواهی، ریشهٔ عمومی و اسناد است. پایگاه داده، ریشهٔ خصوصی و قالب‌ها به پشتیبان مستقل قبلی نیاز دارند. برای هر آتلیه فایل رمز‌شده را روزانه به رسانهٔ جدا منتقل کنید، هش دو سمت را مقایسه کنید و هفت روزانه و چهار هفتگی نگه دارید. انتقال خارجی دستی است. دیسک میزبان و BitLocker مستقلاً تأیید نشده‌اند. نسخهٔ رمز‌شده از PDF خام، فایل موقت، چاپ و دستگاه آلوده محافظت نمی‌کند.

بازیابی فقط در مسیر مجزای محدود، با رمز موجود و شناسه و شمارهٔ اسلات اصلی انجام شود. جایگزینی خودکار فایل زنده انجام نمی‌شود.

~~~bash
cd "/opt/hekmat/managers-$(cat /opt/hekmat-atelier-live/current/RELEASE_SHA)" || exit
read -rp 'Workspace without ws-: ' ID
read -rp 'Original slot 1 or 2: ' SLOT
read -rp 'Absolute backup path: ' FILE
flock -w 180 /run/hekmat-archive.lock /opt/hekmat-atelier-live/node desktop/ops/fleet.mjs recover "$ID" "$SLOT" "$FILE"
~~~

## بازگشت

دستور دوم بازگشت فقط برای پایگاه قدیمی است. پشتیبان قبلی و کلیدها حفظ می‌شوند. در صورت نیاز کد از مسیر انتشار نسخهٔ قبلی بازگردد.

~~~bash
cd "/opt/hekmat/managers-$(cat /opt/hekmat-atelier-live/current/RELEASE_SHA)" || exit
bash desktop/ops/managers.sh stop
bash desktop/ops/hakmat.sh rollback
systemctl is-active hakmat-copy.timer
curl -fsS https://atlier.akmaofficial.ir/api/readiness
~~~
