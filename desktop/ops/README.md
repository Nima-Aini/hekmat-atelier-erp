# راه‌اندازی محدود حکمت ۰٫۳٫۰

فقط پس از مجوز صریح مالک. هیچ یک از این دستورها در محیط عملیاتی اجرا نشده است. در این نسخه سه نصاب مشترک هستند. کلید ریشه در اختیار مالک می‌ماند و هر آتلیه فقط کلید خودش را دارد. کلید عمومی ریشه از طریق سیاست مدیر دستگاه در HKLM ثبت می‌شود. هیچ بسته‌ای ریشه نمی‌سازد. گواهی Ed25519 نام محیط و کلید همان آتلیه را به هم متصل می‌کند. نام legacy مخصوص پایگاه قدیمی حکمت است و دوباره تخصیص نمی‌یابد. برای آتلیه‌های دیگر از ws- و شناسهٔ ثبت شده استفاده شود. فقط یک کلید فعال برای هر نام گواهی شود. تغییر کلید مستلزم انتقال کنترل‌شده به پروفایل تازه است. گواهی آفلاین ابطال آنی ندارد.

## پیش‌نیاز و استقرار

مالک ابتدا انتشار همین تغییر را روی شاخهٔ staging مجاز کند. بعد از ادغام مجاز در codex/phase2-hardening، مسیر موجود audit-checks.yml انتشار و آزمون را اجرا می‌کند. برای اجرای دستی همان مسیر در صورت نیاز از فرمان زیر استفاده کنید. اجرای مجدد همزمان لازم نیست.

```sh
gh workflow run deploy-staging.yml --repo Nima-Aini/hekmat-atelier-erp --ref codex/phase2-hardening
```

روی میزبان از یک checkout مستقل، فقط‌خواندنی برای حساب سرویس، تحت مالکیت مدیر در /opt، با همان SHA فایل /opt/hekmat-atelier-live/current/RELEASE_SHA استفاده کنید. وابستگی‌ها را پیش از قفل کردن مسیر با حساب ساخت نصب کنید. فایل محیطی و کلید داخل checkout نگذارید. دستورات زیر فرض می‌کنند PostgreSQL محلی، Node 24 در PATH سرویس و حساب hekmat-at-legacy موجود است. حالت PM2 یا نام متفاوت باید پیش از اجرا بازبینی شود. فایل legacy.env با سطح ۰۶۰۰ باید DATABASE_URL همان محیط را داشته باشد. به متغیرهای محیطی ارثی برای آدرس پایگاه تکیه نکنید.

```sh
npm ci
npm ci --prefix desktop
systemctl show hekmat-atelier-legacy.service -p User -p WorkingDirectory
test "$(git rev-parse HEAD)" = "$(cat /opt/hekmat-atelier-live/current/RELEASE_SHA)"
sudo bash desktop/ops/hakmat.sh keys
```

فقط فایل عمومی /etc/hekmat/keys/hakmat/verify.pem را به نام hakmat.pem به میزبان محافظت‌شدهٔ مالک منتقل کنید. اثرانگشت اعلام‌شده را مستقل مقایسه کنید. در همان میزبان مالک، از ریشهٔ کد، فقط بار اول دو فرمان اول را اجرا کنید. ریشهٔ موجود را دوباره نسازید.

```sh
sudo install -d -m700 /srv/owner-offline
sudo node desktop/provision.mjs /srv/owner-offline/platform
read -r -p 'Tenant SHA256: ' PIN
sudo node --import tsx desktop/enroll.mjs /srv/owner-offline/platform/sign.pem legacy "$PWD/hakmat.pem" "$PIN" /srv/owner-offline/hakmat.cert
```

از کلیدهای خصوصی نسخهٔ پشتیبان رمزگذاری‌شده نزد مالک بگیرید. فقط platform/verify.pem با نام root.pem و hakmat.cert را به سرور برگردانید. کلید پایهٔ ویندوز را با همان root.pem از منبع مستقل و اثرانگشت ریشه، در PowerShell مدیریتی هم‌معماری ویندوز ثبت کنید. اجرای دوم عمداً کلید را جایگزین نمی‌کند.

```powershell
$pin = Read-Host 'Platform SHA256'
.\desktop\ops\register-root.ps1 -PublicPem 'D:\verified\root.pem' -Fingerprint $pin
```

## آزمون سرور و فعال‌سازی

پیش از اجرا نصاب تأییدشده را بدون پسوند تکراری در /srv/verified بگذارید. مسیر Chromium مدیریت‌شده و پوشهٔ قالب شامل 001.jpg و 002.jpg را تطبیق دهید. فضای بایگانی در /var/lib/hekmat/hakmat/issued باید روی دیسک محافظت‌شده با سهمیه و پشتیبان باشد. اسکریپت فقط برای آماده‌سازی اولیه است. در اجرای نیمه‌کاره فایل‌های قبلی را بررسی کنید و کلید تازه نسازید.

```sh
sudo bash desktop/ops/hakmat.sh prepare /srv/verified/root.pem /srv/verified/hakmat.cert /srv/verified/Hekmat-Atelier-Setup-Windows10-11-x64.exe /opt/managed/chromium/chrome /srv/verified/templates
sudo -u hekmat-at-legacy fc-match 'Noto Sans Arabic:lang=fa'
sudo systemctl start hekmat-archive@hakmat.service
sudo journalctl -u hekmat-archive@hakmat.service -n 25 --no-pager
sudo systemctl show hekmat-archive@hakmat.service -p Result -p MemoryPeak -p CPUUsageNSec
sudo du -sh /var/lib/hekmat/hakmat/issued
df -h /var/lib/hekmat
free -m
```

پس از prepare یک قرارداد ساختگی جدید با مجوز آزمون در استیجینگ تأیید کنید و اجرای تکی را تکرار کنید. فقط قراردادهای تأیید شده از زمان prepare پردازش می‌شوند. فایل PDF تولیدشده را از روی فهرست issued.json با کنترل هش بررسی کنید. فونت، دو صفحه، سریال قرمز، تاریخ، نبود بریدگی و چاپ ۱۰۰٪ باید تأیید شوند. در صورت شکست sandbox یا فقدان فونت توقف کنید. اگر قراردادهای قدیمی اصل بایگانی‌شده ندارند، بازهٔ جدید یا خروجی بدون PDF بگیرید. رندر از official_snapshot انجام می‌شود و معادل بایتی چاپ تاریخی فرض نمی‌شود.

فقط پس از قبولی روی ویندوز مدرن و تأیید مالک برای یک کارمند مجاز دستور زیر را اجرا کنید. شناسهٔ کارمند لازم است، نه شناسهٔ حساب ورود.

```sh
read -r -p 'Employee UUID: ' EMPLOYEE
sudo bash desktop/ops/hakmat.sh activate "$EMPLOYEE"
systemctl list-timers 'hekmat-archive*'
```

ورود با کارمند مجاز و کارمند غیرمجاز، هش دانلود، ورود بسته و رویداد OFFLINE_EXPORT را کنترل کنید. هیچ تنظیمی در محیط مشترک یا سایر آتلیه‌ها اضافه نکنید. ۷ فقط آزمون ساختگی است. اگر نصاب مجدداً ساخته شد هش اسکریپت باید پس از تأیید مستقل به‌روزرسانی شود. امضای Authenticode انجام نشده است.

زمان‌بندی فقط از طریق واحد مشترک systemd مجاز است. اجرا مستقیم قفل سراسری را ندارد. flock روی فایل ثابت ریشه فقط یک اجرای همزمان را می‌پذیرد. برخورد کد ۷۵ و تلاش مجدد در نوبت بعد دارد. هر ۵ تا ۶ دقیقه، حداکثر ۱۰۰ شناسه و ۵ سند، سقف ۱۵۰ ثانیه، ۷۶۸ MiB و ۵۰٪ یک هسته اعمال می‌شود. سقف نرم هر آتلیه HEKMAT_ARCHIVE_MIB با پیش‌فرض ۱۰۲۴ و کف فضای آزاد ۲ GiB است. در هشدار ۸۰٪، ۲۰۰۰ سند یا نزدیک شدن فهرست به ۵۱۲ KiB ظرفیت را بازبینی کنید. فایل‌های موقت ناتمام پاک می‌شوند. PDF بی‌مدخل پس از توقف ناگهانی ممکن است روی دیسک بماند و در سهمیه حساب شود. حذف خودکار اصل سند انجام نمی‌شود.

## بازگشت

```sh
sudo bash desktop/ops/hakmat.sh rollback
systemctl is-active hekmat-atelier-legacy.service
```

این کار تایمر و واحد بایگانی را متوقف و تنظیم آزمایش را از سرویس حکمت جدا می‌کند. کلید، بایگانی، پایگاه و دادهٔ کاربر حفظ می‌شوند. در صورت نیاز به بازگشت کد از مسیر انتشار قبلی استیجینگ با مجوز مالک استفاده کنید. قفل یا حذف نسخه‌های قبلی روی دستگاه جداگانه بررسی شود. با هر تغییر سیاستی که در مجوزهای ثبت‌شده منعکس نشده، HEKMAT_ACCESS_EPOCH را در تنظیم وب تغییر دهید و بستهٔ تازه صادر کنید.
