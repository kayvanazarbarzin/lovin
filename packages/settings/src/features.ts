// Feature flags for P1/P2 features (T-501, PRD §4, E04.F4). A flag is a tenant `bool` setting
// `feature.<area>.<name>`, off by default, so the generic settings form gives it history, rollback,
// audit and `setting.changed.v1`. Each feature task adds its flag to the catalog with the feature;
// its API routes name the flag in `config.feature` and answer 404 while it is off.
import type { SettingDefinition } from './definition.ts';

export type FeatureKey = `feature.${string}.${string}`;

export function featureFlag(key: FeatureKey, labelFa: string): SettingDefinition {
  return {
    key,
    valueType: 'bool',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: false,
    labelFa,
  };
}

/** Every feature flag (T-501 onwards); the catalog lists them after the platform settings. */
export const FEATURE_FLAG_DEFINITIONS: readonly SettingDefinition[] = [
  featureFlag('feature.sales.forecast', 'سهمیه‌ها، قلمروها و پیش‌بینی فروش'),
  featureFlag(
    'feature.sales.erp',
    'اتصال فقط‌خواندنی به ERP (راهکاران): مشتریان، کالا و قیمت، وضعیت فاکتور',
  ),
  featureFlag(
    'feature.sales.erp_write',
    'ارسال پیش‌فاکتور و مشتری تازه به ERP پس از تأیید مدیر فروش',
  ),
  featureFlag('feature.marketing.ads', 'هزینهٔ تبلیغات، CAC، CPL و ROAS'),
  featureFlag('feature.marketing.attribution', 'مدل‌های انتساب درآمد به کمپین و کانال'),
  featureFlag('feature.marketing.experiments', 'آزمایش A/B عنوان، دکمه و متن'),
  featureFlag('feature.marketing.seo', 'ممیزی سئو، نقشهٔ سایت و نگاشت کلیدواژه'),
  featureFlag('feature.marketing.nurture', 'برنامه‌های پرورش مخاطب (nurture)'),
  featureFlag('feature.content.media', 'برش ویدئو، فریم و تبدیل قالب (FFmpeg)'),
  featureFlag('feature.content.transcripts', 'متن گفتار، زیرنویس فارسی و ترجمهٔ ویدئو'),
  featureFlag('feature.content.video_edit', 'پروژهٔ ویدئو چندلایه، پیش‌نمایش و ساخت نهایی'),
  featureFlag(
    'feature.cti.queues',
    'صف‌های مهارت‌محور، تماس برگشتی سررسیددار و تماس زمان‌بندی‌شده',
  ),
  featureFlag('feature.cti.monitor', 'نظرسنجی پس از تماس و شنود، نجوا و ورود سرپرست به تماس'),
  featureFlag('feature.cti.voice_bot', 'ربات صوتی فارسی پاسخ‌گوی تماس با انتقال به کارشناس'),
  featureFlag(
    'feature.cti.transcription',
    'رونویسی فارسی تماس‌های ضبط‌شده با حذف اطلاعات شخصی و بازبینی انسانی',
  ),
  featureFlag(
    'feature.cti.call_analysis',
    'خلاصه، احساس و تشخیص شکایت تماس با هوش مصنوعی؛ پرونده فقط با تأیید انسان',
  ),
  featureFlag('feature.eval.production', 'ارزیابی نمونه‌های واقعی پاسخ‌های هوش مصنوعی'),
  featureFlag('feature.content.smart_publish', 'پیشنهاد بهترین زمان انتشار از روی بازدهی گذشته'),
  featureFlag('feature.ai.suggestions', 'پیشنهاد هوش مصنوعی برای کمپین و لحن برند'),
  featureFlag(
    'feature.meetings.room_policy',
    'مدیران انتخابی، اتاق انتظار مهمان و سقف مدت جلسهٔ آنلاین',
  ),
  featureFlag('feature.meetings.recording', 'ضبط جلسهٔ آنلاین با Jibri و نگهداری رمزشدهٔ فایل'),
];
