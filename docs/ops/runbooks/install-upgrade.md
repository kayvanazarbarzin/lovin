# نصب و ارتقا

**کاربرد:** نصب لاوین روی سرور تازه، یا نصب نسخهٔ جدید روی نصبی که کار می‌کند.
**دسترسی لازم:** کاربر سیستم‌عامل سرور (مالک پوشهٔ نصب) و `system_admin` در لاوین.
**جزئیات بیشتر:** [`docs/ops/INSTALL.md`](../INSTALL.md).

## نصب روی سرور تازه

1. پیش‌نیازها: Docker با Compose نسخهٔ ۲، Node.js 22، pnpm 10 (`corepack enable`) و git.
2. دریافت کد و وابستگی‌ها:
   ```bash
   git clone <repo> lavin && cd lavin
   pnpm install
   ```
3. ساختن `.env` و کلید رمزگذاری رازها (KEK)، فقط یک بار:
   ```bash
   pnpm setup:env --host <نام-سرور>
   ```
   فرمان فقط **نام** متغیرها را چاپ می‌کند. از `.env` و `.secrets/lavin.kek` با هم و **جدا از** پشتیبان پایگاه داده نسخهٔ امن بگیرید.
4. بالا آوردن سرویس‌ها: `pnpm stack:up`، به‌علاوهٔ هر بخشی که استفاده می‌کنید (`pnpm stack:up:crm`، `stack:up:bpm`، `stack:up:cti`، `stack:up:mail`، `stack:up:ai`، `stack:up:obs`، `stack:up:backup`).
5. آماده‌سازی پایگاه داده و دسترسی‌ها:
   ```bash
   pnpm db:migrate && pnpm authz:seed && pnpm org:install
   ```
6. اگر CRM نصب است: `pnpm crm:setup` با توکن موقت مدیر Corteza در `CORTEZA_ADMIN_TOKEN` (فقط برای همین اجرا؛ هرگز ذخیره نشود). شناسهٔ کلاینتی را که چاپ می‌کند در `CORTEZA_CLIENT_ID` بگذارید.
7. اجرای برنامه‌ها: `pnpm api:dev`، `pnpm worker:dev`، `pnpm web:dev`، و در صورت نیاز `pnpm cti:dev` و `pnpm ai:dev`.
8. ورود اول با کاربر `breakglass` ([ورود اضطراری](break-glass.md)). سپس در `/admin/identity` رمز یک‌بارمصرف مدیران را اجباری کنید و مدیران را در `/admin/users` تعریف کنید.

## ارتقا به نسخهٔ جدید

1. در `/admin/system` ببینید آخرین پشتیبان پایگاه داده و فایل‌ها موفق بوده است. اگر نبوده، اول [پشتیبان‌گیری](backup-restore.md) را درست کنید. مهاجرت‌های پایگاه داده فقط رو به جلو هستند و راه برگشت، بازیابی از پشتیبان است.
2. برنامه‌ها را متوقف کنید (API، worker، درگاه‌های CTI و هوش مصنوعی).
3. نسخهٔ جدید را بگیرید:
   ```bash
   git fetch --tags && git checkout <برچسب-نسخه>
   pnpm install
   ```
4. متغیرهایی را که نسخهٔ جدید لازم دارد اضافه کنید. فرمان فقط متغیرهای تازهٔ `env.example` را به انتهای `.env` می‌افزاید، رازها را تصادفی می‌سازد، به خطوط موجود و KEK دست نمی‌زند و فقط نام‌ها را چاپ می‌کند:
   ```bash
   pnpm setup:env --upgrade
   ```
   بعد از آن دوباره از `.env` نسخهٔ امن بگیرید.
5. سرویس‌ها را با همان بخش‌هایی که استفاده می‌کنید بالا بیاورید: `pnpm stack:up` و بقیه. این فرمان تنظیمات Keycloak را از کد دوباره اعمال می‌کند؛ گذرواژه‌ها و رمز یک‌بارمصرف کاربران حفظ می‌شوند.
6. مهاجرت پایگاه داده و به‌روزرسانی دسترسی‌ها:
   ```bash
   pnpm db:migrate && pnpm authz:seed
   ```
7. برنامه‌ها را دوباره اجرا کنید.

## بررسی بعد از کار

- `/admin/system`: همهٔ اجزا «در دسترس»، فهرست «در انتظار راه‌اندازی دوباره» خالی، و نشانی پایه بدون هشدار.
- یک کاربر عادی وارد شود و صندوق پیام و برد کارها را باز کند.
- اگر ارتقا شکست خورد: نسخهٔ قبلی را `checkout` کنید و از آخرین پشتیبان [بازیابی](backup-restore.md) کنید.

## اجرای آزمایشی

- [x] ۱۴۰۵/۰۹/۱۹ (2026-12-10) — نصب تازه روی پروژهٔ جدای compose بدون دسترسی به اینترنت (AT-12، `pnpm acceptance:at12`) و پروژهٔ مبدأ AT-19: مراحل ۴ و ۵ و راه‌اندازی Keycloak و CRM خودکار اجرا شد؛ همه موفق. `setup:env` در این اجراها جایش را به متغیرهای ساختهٔ ابزار داد.
- [x] ۱۴۰۵/۰۹/۱۹ (2026-12-10) — ارتقا روی پشتهٔ محلی `lavin` (T-419): `pnpm db:migrate` مهاجرت 0073 را اعمال کرد و `pnpm authz:seed` تغییری نداشت. `pnpm stack:up` متوقف شد چون `KEYCLOAK_ADMIN_API_CLIENT_SECRET` در `.env` قدیمی نبود. مرحلهٔ ۴ (`pnpm setup:env --upgrade`) به همین دلیل اضافه شد.
- [x] ۱۴۰۵/۰۹/۱۹ (2026-12-10) — مراحل ۴ تا ۶ ارتقا با `pnpm acceptance:runbooks` (T-419) روی پروژهٔ جدای compose به نام `lavin-runbooks`، با `.env` و KEK ساختهٔ `pnpm setup:env` در یک پوشهٔ موقت (۲۹ از ۲۹ بررسی موفق): `.env` به حالت پیش از T-345 برگردانده شد و `stack:up` با خطای `required variable KEYCLOAK_ADMIN_API_CLIENT_SECRET is missing a value` متوقف شد. سپس `pnpm setup:env --upgrade` فقط `KEYCLOAK_ADMIN_API_CLIENT_SECRET` و `ALERT_WEBHOOK_TOKEN` را افزود و به خطوط قبلی و KEK دست نزد. بعد از آن پشته بالا آمد و `db:migrate`، `authz:seed`، `crm:setup` و `org:install` اجرا شدند. روی پشتهٔ محلی `lavin`، اجرای `pnpm setup:env --upgrade` با مالک آن است.
