# نصب لاوین / Installing Lavin

[فارسی](#فارسی) · [English](#english)

## فارسی

### پیش‌نیازها
- Docker با Compose نسخهٔ ۲، Node.js 22، pnpm 10 (`corepack enable`) و git.
- حدود ۸ گیگابایت حافظه برای سرویس‌های هسته (PostgreSQL، Valkey، NATS، SeaweedFS، Keycloak).

### مراحل
```bash
git clone <repo> lavin && cd lavin
pnpm install
pnpm setup:env --host <نام-سرور>     # مثلاً crm.example.ir؛ بدون --host یعنی localhost
pnpm stack:up
pnpm db:migrate && pnpm authz:seed && pnpm org:install
```
`pnpm org:install` کاربر اضطراری را به سازمان وصل می‌کند و به سرویس‌های خود لاوین (worker و ربات صوتی) نقش محدودشان را می‌دهد؛ به این حساب‌ها دستی نقش ندهید.

سپس برنامه‌ها را اجرا کنید (`pnpm api:dev`، `pnpm worker:dev`، `pnpm web:dev`). کانتینرهای تولیدی در فاز سخت‌سازی می‌آیند.

### `setup:env` چه می‌کند
- فایل `.env` را از `env.example` می‌سازد:
  - برای همهٔ گذرواژه‌ها، کلیدها و رازهای سرویس‌ها مقدار تصادفی می‌گذارد؛
  - یک شناسهٔ سازمان (`LAVIN_TENANT_ID`) می‌سازد؛
  - نام سرور را در نشانی‌هایی که مرورگر باز می‌کند قرار می‌دهد (`LAVIN_WEB_URL`، `S3_PUBLIC_URL`، `JITSI_PUBLIC_URL`، `OIDC_ISSUER`).
- کلید رمزگذاری رازها (KEK) را در `.secrets/lavin.kek` می‌سازد.
- هر دو فایل فقط برای کاربر جاری خواندنی‌اند (`0600`).
- فقط **نام** متغیرهای ساخته‌شده را چاپ می‌کند و هیچ مقدار محرمانه‌ای را نشان نمی‌دهد.
- اگر `.env` یا فایل KEK از قبل وجود داشته باشد، کاری نمی‌کند و با خطا خارج می‌شود. هیچ‌وقت چیزی را بازنویسی نمی‌کند، چون KEK تازه همهٔ رازهای ذخیره‌شده را غیرقابل‌خواندن می‌کند.
- بعد از گرفتن نسخهٔ جدید، `pnpm setup:env --upgrade` فقط متغیرهای تازهٔ `env.example` را به `.env` اضافه می‌کند و به خطوط موجود و KEK دست نمی‌زند ([ارتقا](runbooks/install-upgrade.md)).

### بعد از این مرحله هیچ فایلی را ویرایش نکنید
مدیر سیستم بعد از `setup:env` دیگر هیچ فایلی را دستی ویرایش نمی‌کند. همهٔ تنظیمات دیگر در رابط مدیریت انجام می‌شود:
- `/admin/settings` برای تنظیمات، زبان‌ها و نشانی سرویس‌ها؛
- `/admin/channels` برای حساب‌های کانال؛
- `/admin/system` برای وضعیت سرویس‌ها و چرخش رازها.

`.env` فقط مقادیری را نگه می‌دارد که سرویس‌ها پیش از دسترسی به پایگاه داده لازم دارند (لایهٔ راه‌اندازی، `docs/agent/ADMIN-CONFIG-AUDIT.md`).

### ورود اول
- با کاربر اضطراری `breakglass` وارد شوید.
- گذرواژه‌اش مقدار `KEYCLOAK_BREAKGLASS_PASSWORD` در `.env` است. آن را روی خود سرور بخوانید، مثلاً با `grep KEYCLOAK_BREAKGLASS_PASSWORD .env`، و در گاوصندوق نگه دارید.
- بلافاصله برای این کاربر رمز یک‌بارمصرف (OTP) فعال کنید.

### پشتیبان‌گیری
- از `.env` و `.secrets/lavin.kek` با هم پشتیبان بگیرید، **جدا از** پشتیبان پایگاه داده.
- بدون KEK، رازهای ذخیره‌شده (توکن کانال‌ها، کلیدهای سرویس) دیگر رمزگشایی نمی‌شوند.

### شبکه
- درگاه‌ها فقط روی `127.0.0.1` باز می‌شوند.
- دسترسی از رایانه‌های دیگر به یک reverse proxy با TLS نیاز دارد که در فاز سخت‌سازی اضافه می‌شود.
- تا آن زمان، لاوین را روی خود سرور یا از طریق تونل SSH باز کنید.

### نصب دوباره از صفر
`docker compose … down -v` و حذف `.env` و KEK **همهٔ داده‌ها را پاک می‌کند**. فقط روی سروری انجامش دهید که داده‌اش دیگر لازم نیست.

## English

### Requirements
- Docker with Compose v2, Node.js 22, pnpm 10 (`corepack enable`) and git.
- About 8 GB of memory for the core services (PostgreSQL, Valkey, NATS, SeaweedFS, Keycloak).

### Steps
```bash
git clone <repo> lavin && cd lavin
pnpm install
pnpm setup:env --host <server-name>   # e.g. crm.example.ir; no --host means localhost
pnpm stack:up
pnpm db:migrate && pnpm authz:seed && pnpm org:install
```
`pnpm org:install` ties the emergency user to the organization and gives Lavin's own services (the worker and the voice bot) their limited roles; do not give these accounts a role by hand.

Then start the applications (`pnpm api:dev`, `pnpm worker:dev`, `pnpm web:dev`). Production containers come with the hardening phase.

### What `setup:env` does
- Writes `.env` from `env.example`:
  - every password, key and service-client secret gets a random value;
  - a new `LAVIN_TENANT_ID` is created;
  - the server name goes into the URLs a browser opens (`LAVIN_WEB_URL`, `S3_PUBLIC_URL`, `JITSI_PUBLIC_URL`, `OIDC_ISSUER`).
- Writes the key-encryption key to `.secrets/lavin.kek`.
- Both files are readable by the current user only (`0600`).
- Prints only the **names** of the generated variables, never a secret.
- If `.env` or the KEK file already exists, it does nothing and exits with an error. It never overwrites, because a new KEK would make every stored secret unreadable.
- After pulling a new version, `pnpm setup:env --upgrade` appends only the variables `env.example` added since, leaving existing lines and the KEK alone ([upgrade runbook](runbooks/install-upgrade.md), in Persian).

### No file editing after this step
The administrator never edits files after `setup:env`. Everything else is set in the admin UI:
- `/admin/settings` for settings, languages and service endpoints;
- `/admin/channels` for channel accounts;
- `/admin/system` for component status and secret rotation.

`.env` keeps only what the services need before they can read the database (the bootstrap tier, `docs/agent/ADMIN-CONFIG-AUDIT.md`).

### First sign-in
- Sign in as the break-glass user `breakglass`.
- Its password is the `KEYCLOAK_BREAKGLASS_PASSWORD` value in `.env`. Read it on the server itself, for example with `grep KEYCLOAK_BREAKGLASS_PASSWORD .env`, and keep it in the safe.
- Enrol a one-time password (OTP) for this user right away.

### Backups
- Back up `.env` and `.secrets/lavin.kek` together, **apart from** the database backups.
- Without the KEK, stored secrets (channel tokens, service keys) cannot be decrypted.

### Network
- Ports bind to `127.0.0.1` only.
- Access from other machines needs a TLS reverse proxy, which the hardening phase adds.
- Until then, open Lavin on the server itself or through an SSH tunnel.

### Reinstalling from scratch
`docker compose … down -v` and deleting `.env` and the KEK **erase all data**. Do it only on a server whose data is no longer needed.
