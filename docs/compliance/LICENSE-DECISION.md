# تصمیم مجوز — LIC-GATE-001

> وضعیت: **بسته (Closed) — 2026-11-26** — مالک پروژه اعلام کرد اجازه استفاده از کد سه مخزن آرکان را دارد.
> اقدام باقی‌مانده: نسخه مکتوب اجازه در `docs/compliance/permissions/` بایگانی شود (ترجیحاً با افزودن فایل LICENSE به مخازن بالادستی).
> تاریخ: 2026-11-26 | مرجع: PRD §2.2، §21 (R-01، R-14)
> این سند نظر مهندسی است، نه مشاوره حقوقی.

## ۱. وضعیت مخازن مرجع

| مخزن | مجوز | شواهد | تصمیم فعلی |
|---|---|---|---|
| personal-branding-studio | **نامشخص** (بدون LICENSE) | همه commitها از `siavash-smf`؛ README عبارت «رایگان و متن‌باز» دارد که جانشین مجوز حقوقی نیست | فقط مرجع رفتار |
| arkan-website-chatbot | **نامشخص** | `package.json: "private": true`؛ بدون LICENSE | فقط مرجع رفتار + mapping مهاجرت داده |
| arkan-eval | **نامشخص** | `"private": true`؛ بدون LICENSE | فقط مرجع رفتار |
| ruflo (fork + upstream) | MIT | فایل LICENSE، `Copyright (c) 2024-2026 ruvnet` | مجاز؛ فقط ابزار توسعه |

### دارایی‌های جانبی در مخازن
| دارایی | مجوز | تصمیم |
|---|---|---|
| Vazirmatn | SIL OFL 1.1 | مجاز؛ از منبع اصلی (rastikerdar/vazirmatn) دریافت شود، نه از مخازن |
| Estedad | SIL OFL 1.1 (منبع اصلی) | مجاز با دریافت از منبع اصلی |
| GSAP (`gsap.min.js`) | GSAP Standard License (غیر OSI) | استفاده نمی‌شود |
| تصاویر، برندگاید، پرامپت‌ها، Golden Set و پایگاه دانش آرکان | مالکیت شرکت آرکان/نویسنده | **ممنوع** در کد و seed محصول |

## ۲. قواعد بازاستفاده (پس از اجازه)

- کد مجاز است، ولی فقط وقتی **با معماری لاوین سازگار** باشد (RBAC سمت سرور، Provider محلی، چندکاربره). کد ناسازگار بازنویسی می‌شود؛ کپی صرفاً برای صرفه‌جویی ممنوع است.
- هر فایل اقتباسی در سرآیند منبع و SHA را ذکر کند و در `THIRD_PARTY_NOTICES.md` ثبت شود.
- **داده، پرامپت، برندگاید، تصاویر و Golden Set شرکت آرکان همچنان وارد seed یا داده واقعی نمی‌شود** مگر با دستور صریح مالک.
- پرچم‌های قرمز `repo-audit.md` §۳ هرگز منتقل نمی‌شوند.

## ۲-ب. قواعد clean-room (منسوخ — فقط برای سابقه)

1. ایجنت/توسعه‌دهنده‌ای که کد مرجع را می‌خواند، فقط **مشخصات رفتاری** (spec) و **fixture مصنوعی** خروجی می‌دهد؛ پیاده‌سازی از روی spec انجام می‌شود.
2. هیچ قطعه کد، SQL، پرامپت، متن UI یا داده‌ای کپی نمی‌شود. نام موجودیت‌های عمومی دامنه (Deal، Contact…) مشمول نیست.
3. هر PR در فیلد `source_refs` فقط به spec ارجاع می‌دهد. CI با ابزار تشخیص شباهت کد (مثل `jscpd` روی مخازن مرجع) بررسی می‌کند.
4. اگر اجازه مکتوب برسد، این بخش با ADR جدید و نسخه دقیق commitهای مجاز به‌روزرسانی می‌شود.

## ۳. ماتریس مجوز اجزای پلتفرم

| جزء | مجوز | وضعیت | ملاحظه |
|---|---|---|---|
| Next.js / React | MIT | ✅ | |
| Payload CMS | MIT | ✅ | |
| Corteza | Apache-2.0 | ✅ | |
| Flowable OSS Engine | Apache-2.0 | ✅ | فقط Engine/REST؛ محصولات Flowable Work/Design ممنوع |
| bpmn-js / dmn-js | bpmn.io License | ❌ | مالک watermark را نپذیرفت؛ استفاده نمی‌شود (ADR-002) |
| bpmn-moddle / dmn-moddle | MIT | ✅ | خواندن/نوشتن XML استاندارد BPMN/DMN |
| @xyflow/react (React Flow) | MIT | ✅ | بوم طراح فرایند خودی |
| Apache KIE BPMN/DMN standalone editors | Apache-2.0 | ⚠️ | نامزد PoC؛ سازگاری با Flowable بررسی شود |
| Keycloak | Apache-2.0 | ✅ | |
| PostgreSQL / pgvector | PostgreSQL License | ✅ | |
| Valkey | BSD-3-Clause | ✅ | جایگزین Redis |
| NATS JetStream | Apache-2.0 | ✅ | |
| SeaweedFS | Apache-2.0 | ✅ | جایگزین MinIO (AGPL) |
| Jitsi Meet | Apache-2.0 | ✅ | |
| Jibri (ضبط جلسه) | Apache-2.0 | ✅ | پروفایل `meet-record`؛ تصویر از Dockerfile بالادستی pin‌شده (commit `aa76415`) با `USE_CHROMIUM=1` ساخته می‌شود، نه تصویر رسمی amd64 که Google Chrome دارد (T-543، تأیید مالک 2026-12-13) |
| Chromium (بستهٔ Debian، داخل کانتینر Jibri) | BSD-3-Clause (اجزای جانبی با مجوزهای ثبت‌شده در بستهٔ Debian) | ✅ | فقط داخل کانتینر `jitsi-jibri` برای ضبط؛ بدون link (T-543، تأیید مالک 2026-12-13) |
| FFmpeg + x264 (بستهٔ Debian، داخل کانتینر Jibri) | GPL-2.0-or-later | ✅ | برنامهٔ جدا که Jibri اجرا می‌کند؛ Lavin فقط فایل MP4 خروجی را می‌خواند؛ بدون link، مثل Asterisk و ClamAV (T-543، تأیید مالک 2026-12-13) |
| Ollama | MIT | ✅ | |
| vLLM | Apache-2.0 | ✅ | نیازمند GPU |
| مدل‌های زبانی | متغیر | ⚠️ | هر مدل جداگانه: Qwen (اکثراً Apache-2.0)، Llama (Community License با محدودیت) — در ADR-004 |
| OpenTelemetry / Prometheus | Apache-2.0 | ✅ | |
| Prometheus Alertmanager | Apache-2.0 | ✅ | پروفایل `obs`، pin با digest (T-412، تأیید مالک 2026-12-10) |
| Perses | Apache-2.0 | ✅ | داشبورد به‌صورت کد، پروفایل `obs`، pin با digest (T-412، تأیید مالک 2026-12-10) |
| Grafana | AGPL-3.0 | ⚠️ | استفاده نمی‌شود: به‌جای آن Perses (تصمیم مالک 2026-12-10، T-412) |
| pgBackRest | MIT | ✅ | پشتیبان PostgreSQL و بایگانی WAL، پروفایل `backup`، از مخزن PGDG روی تصویر pin‌شدهٔ pgvector (T-413، تأیید مالک 2026-12-10) |
| restic | BSD-2-Clause | ✅ | پشتیبان رمزشدهٔ فایل‌ها، پروفایل `backup`، از Debian (T-413، تأیید مالک 2026-12-10) |
| Asterisk / Issabel | GPL-2.0 | ✅ | فقط ارتباط شبکه‌ای (AMI/ARI)؛ بدون link |
| ClamAV | GPL-2.0 | ✅ | سرویس جدا، بدون link |
| espeak-ng (تبدیل متن فارسی به واج برای TTS) | GPL-3.0-or-later | ✅ | برنامهٔ جدا داخل کانتینر `tts-service`؛ کد Lavin آن را link نمی‌کند (ADR-014، تأیید مالک 2026-12-17، T-532) |
| مدل `alifthi/persian-TTS` (وزن‌های VITS، ONNX) | CC-BY-4.0 | ⚠️ | نامزد TTS ربات صوتی (ADR-014، T-532)؛ داده‌های آموزش طبق کارت مدل CC0/MIT/CC-BY؛ ذکر نام سازنده الزامی (NOTICE سرویس `tts-service`)؛ انتخاب نهایی با مالک پس از شنیدن |
| onnxruntime | MIT | ✅ | اجرای مدل VITS روی CPU در کانتینر `tts-service` (ADR-014، T-532) |
| صداهای فارسی Piper (`rhasspy/piper-voices`، fa_IR) | MIT (مخزن) / داده‌ها متفاوت | ❌ | فقط مقایسهٔ شنیداری در PoC؛ برای ارائه نه: فهرست «استفادهٔ تجاری» خود Piper هیچ صدای فارسی را ندارد (amir: حقِ ناشرِ داده نامعلوم؛ ganji، ganji_adabi و reza_ibrahim از lessac با مجوز پژوهشی؛ magnoliasis بی‌مجوز) — بررسی 2026-12-17، T-532 |
| nodemailer / imapflow / mailparser | MIT-0 / MIT / MIT | ✅ | درایور ایمیل (T-112، تأیید مالک 2026-11-28) |
| @xmldom/xmldom | MIT | ✅ | خواندن پاسخ XML/SOAP اتصال ERP در `packages/erp` (T-509، تأیید مالک 2026-12-16) |
| GreenMail (`greenmail/standalone`) | Apache-2.0 | ✅ | فقط تست و پروفایل `mail` |
| pdfjs-dist / mammoth | Apache-2.0 / BSD-2-Clause | ✅ | استخراج متن PDF/DOCX برای دانش (T-304، تأیید مالک 2026-12-05)؛ بدون OCR |
| FFmpeg (بیلد LGPL، بدون `--enable-gpl`/`nonfree`) | LGPL-2.1-or-later | ✅ | فقط اجرا به‌صورت برنامهٔ جدا در کانتینر `media-worker` با sandbox؛ بدون link (ADR-010، تأیید مالک 2026-12-11) |
| faster-whisper / CTranslate2 | MIT / MIT | ✅ | STT فارسی روی CPU، پیش‌فرض، کانتینر `stt-service` (ADR-010، تأیید مالک 2026-12-11) |
| Whisper large-v3 (کد و وزن‌های مدل) | MIT | ✅ | پروفایل GPU سرویس STT؛ فایل مدل آفلاین (ADR-010، تأیید مالک 2026-12-11) |
| Whisper large-v3-turbo (وزن‌های مدل، نسخهٔ CTranslate2) | MIT | ✅ | مدل پایهٔ STT؛ فایل مدل آفلاین (`docs/poc/stt-fa.md`، تأیید مالک 2026-12-12) |
| Whisper large-v3-turbo فارسی‌شده (givia؛ تبدیل CTranslate2 int8 از MohammadBeigi، نسخهٔ `a965a9c`) | CC-BY-4.0 | ✅ | مدل پیش‌فرض CPU سرویس STT (WER ۷٫۵٪ روی FLEURS)؛ بدون تغییر؛ ذکر نام سازنده در `services/stt-service/NOTICE` الزامی است (تأیید مالک 2026-12-12، T-517) |
| CPython 3.12 و بسته‌های سرویس STT (`services/stt-service/requirements.txt`) | PSF-2.0 (CPython، typing_extensions)؛ بقیه MIT / Apache-2.0 / BSD-3-Clause / MPL-2.0 AND MIT (tqdm)؛ numpy: BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 | ✅ | فقط داخل کانتینر `stt`؛ PyAV (کتابخانه‌های FFmpeg لینک‌شده) و onnxruntime نصب نمی‌شوند (T-517) |
| کتابخانه‌های CUDA 12 از NVIDIA (cuBLAS 12.9، NVRTC 12.9، cuDNN 9؛ `services/stt-service/requirements-gpu.txt`، pin با hash) | انحصاری NVIDIA (`LicenseRef-NVIDIA-Proprietary`؛ NVIDIA Software License Agreement / CUDA EULA) | ✅ | فقط ایمیج GPU سرویس STT (`--build-arg STT_ENGINE=gpu`، `infra/compose/docker-compose.gpu.yml`)؛ ایمیج پیش‌فرض CPU و CI هیچ‌کدام را نصب نمی‌کنند؛ ایمیج روی سرور GPU خود مالک ساخته و اجرا می‌شود و منتشر نمی‌شود؛ بیرون از allowlist §۴ و فقط با همین ردیف (تأیید مالک 2026-12-16، T-544) |
| Squid (بستهٔ Debian trixie، کانتینر پراکسی هر افزونه، `infra/compose/plugin-proxy`) | GPL-2.0-or-later | ✅ | پراکسی خروجی افزونه‌ها؛ برنامهٔ جدا در کانتینر خودش؛ Lavin فقط `squid.conf` می‌نویسد؛ بدون link، مثل ClamAV (ADR-012 §5، T-545، تأیید مالک 2026-12-13) |
| cosign (`ghcr.io/sigstore/cosign` v3.1.5، pin با digest) | Apache-2.0 | ✅ | فقط ابزار ناشر برای امضای بستهٔ افزونه و یک تست CI سازگاری؛ نصب‌کننده امضا را با `crypto` خود Node بررسی می‌کند و بستهٔ تازه‌ای اضافه نمی‌شود (ADR-012 §3، T-545، تأیید مالک 2026-12-13) |
| بسته‌های افزونه (ADR-012) | باید در allowlist همین سند باشد | ⚙️ | `pnpm plugin:install` مجوز SPDX مانیفست و همهٔ اجزای SBOM را با `license-policy.json` می‌سنجد؛ استثنای یک جزء فقط با ردیف همین جدول و فیلد `pluginExceptions` در policy؛ مجوز خود افزونه هرگز استثنا نمی‌گیرد (T-545) |

## ۴. کنترل CI (AT-20)
- تولید `SBOM.json` (CycloneDX) در هر build.
- allowlist مجوز: `MIT, MIT-0, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, PostgreSQL, OFL-1.1, 0BSD, MPL-2.0 (فقط بدون تغییر), Zlib` (Zlib: تأیید مالک 2026-12-05 برای pako از طریق mammoth، T-304)، `PSF-2.0` (تأیید مالک 2026-12-12: CPython و typing_extensions در کانتینر STT، T-517).
- اصلاح برچسب مبهم (`licenseCorrections` در `license-policy.json`): `duck` برچسب «BSD» دارد؛ متن LICENSE آن BSD-2-Clause است (بررسی و تأیید مالک 2026-12-05).
- هر مجوز ناشناخته/AGPL/SSPL/BUSL/Commons-Clause → شکست release gate.

## ۵. اقدام لازم از مالک
- [x] اجازه استفاده از کد سه مخزن آرکان (اعلام مالک 2026-11-26) — بایگانی نسخه مکتوب باقی است
- [x] watermark bpmn.io — رد شد
- [x] سیاست Grafana — استفاده نمی‌شود؛ Perses (تصمیم مالک 2026-12-10)
