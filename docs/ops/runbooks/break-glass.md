# ورود اضطراری (break-glass)

**کاربرد:** AD در دسترس نیست، یا هیچ مدیری نمی‌تواند وارد شود و باید تنظیمی را درست کرد.
**حساب:** کاربر محلی `breakglass` در Keycloak با نقش `super_admin`. به AD وابسته نیست.
**نگهداری:** گذرواژهٔ آن در گاوصندوق سازمان است و دستگاه رمز یک‌بارمصرف (OTP) نزد صاحب گاوصندوق. گذرواژهٔ اولیه همان `KEYCLOAK_BREAKGLASS_PASSWORD` در `.env` هنگام نصب بوده است.

## مراحل

1. استفاده را ثبت کنید: چه کسی، کی، به چه دلیل. ترجیحاً با حضور نفر دوم.
2. گذرواژه را از گاوصندوق بگیرید.
3. صفحهٔ ورود لاوین را باز کنید و با نام کاربری `breakglass`، گذرواژه و کد OTP وارد شوید. اگر OTP هنوز ثبت نشده باشد و کلید «OTP اجباری مدیران» روشن باشد، Keycloak همان‌جا ثبت OTP را می‌خواهد.
4. فقط کار لازم را انجام دهید، مثلاً:
   - `/admin/identity`: درست کردن اتصال AD؛
   - `/admin/users`: برگرداندن نقش یک مدیر؛
   - `/admin/system`: وضعیت اجزا.
5. از حساب خارج شوید.

## بعد از استفاده

1. گذرواژهٔ `breakglass` را عوض کنید: کنسول مدیریت Keycloak (`http://<سرور>:8080/admin/`، با `KEYCLOAK_ADMIN_USER`)، realm `lavin` ← Users ← `breakglass` ← Credentials ← Reset password، با گزینهٔ Temporary خاموش.
2. گذرواژهٔ تازه را در گاوصندوق و در `.env` (`KEYCLOAK_BREAKGLASS_PASSWORD`) بگذارید، تا `pnpm stack:up` بعدی هیچ‌وقت مقدار قدیمی را برنگرداند.
3. ورودها را مرور کنید. هر ورود و هر تلاش ناموفق با `breakglass`:
   - حداکثر حدود دو دقیقه بعد در `/admin/audit` با عملیات `auth.break_glass.sign_in` ثبت می‌شود: زمان، IP، برنامه (`client_id`) و کد خطای Keycloak.
   - هشدار «کسی با حساب اضطراری وارد شد یا تلاش کرد وارد شود» را به نشانی `ops.alert_contact` ایمیل می‌کند.
   - در کنسول Keycloak هم هست (Events ← User events، کاربر `breakglass`، نوع `LOGIN` و `LOGIN_ERROR`) و ۹۰ روز می‌ماند.

   این ثبت و هشدار فقط وقتی کار می‌کند که worker با `KEYCLOAK_ADMIN_API_CLIENT_SECRET` اجرا شود.
4. هر ورودی که در گزارش ثبت نشده، رخداد امنیتی است ([تماس‌های رخداد](incident-contacts.md)).

## اجرای آزمایشی

- [x] ۱۴۰۵/۰۹/۰۶ (2026-11-27) — AT-02، بخش هویت (T-008): `tools/keycloak-realm/src/realm.integration.test.ts` روی Keycloak در Testcontainers با realm از کد (پشتهٔ compose نبود). با AD قطع، ثبت OTP در اولین ورود اجباری شد، ورودهای بعدی OTP خواستند، دو رویداد `LOGIN` ثبت شد، و گذرواژه و OTP بعد از اعمال دوبارهٔ realm حفظ شدند. گرفتن توکن با گذرواژه به‌تنهایی (password grant) روی `lavin-web` و `admin-cli` رد شد.
- [x] ۱۴۰۵/۰۹/۱۹ (2026-12-10) — ورود اضطراری با `pnpm acceptance:runbooks` (T-419) روی پروژهٔ جدای compose به نام `lavin-runbooks`، با `.env` و KEK ساختهٔ `pnpm setup:env` در یک پوشهٔ موقت (۲۹ از ۲۹ بررسی موفق): بعد از `org:install`، کلید «OTP اجباری مدیران» را `super_admin` پیشنهاد و `security_admin` تأیید کرد. اولین ورود `breakglass` ثبت OTP را خواست، گذرواژه به‌تنهایی OTP خواست، و ورود با OTP موفق بود. `/admin/system` با همان حساب پاسخ 200 داد. بعد از کار، گذرواژه با Admin API (همان Reset password کنسول) عوض شد: گذرواژهٔ قدیمی رد شد، تازه به‌همراه OTP وارد شد، و ۳ رویداد `LOGIN` ثبت شد. گذرواژهٔ تازه در `.env` گذاشته و realm دوباره اعمال شد؛ گذرواژهٔ تازه و OTP هر دو حفظ شدند.
- [x] ۱۴۰۵/۰۹/۲۷ (2026-12-18) — هشدار ورود اضطراری (T-563) با `apps/api/src/break-glass-watch.integration.test.ts` روی Keycloak و AD آزمایشی و Postgres، در ۳ از ۳ بررسی:
  - بدون نقش `view-events`، خواندن رویدادها رد شد و چیزی ثبت نشد.
  - یک ورود موفق و یک گذرواژهٔ غلط هر کدام یک ردیف ممیزی شدند، با IP و کد خطای `invalid_user_credentials`.
  - ورود یک کاربر AD ثبت نشد و اجرای دوباره ردیف تکراری نساخت.
  - شاخص هشدار درست شمرد.
  - قاعدهٔ `LavinBreakGlassSignIn` در `pnpm obs:rules:test` فوراً فعال شد و ۱۵ دقیقه بعد رفع شد.
