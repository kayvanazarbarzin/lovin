// Setting definitions live in code and are mirrored into conf.definition (FK target of
// conf.value). Values are parsed with `valueSchema` (value-schema.ts) before a version is stored.
import type { SettingDefinition } from './definition.ts';
import { SCHEDULE_FREEZE_DEFINITION } from './content-schedule.ts';
import {
  ATTRIBUTION_DEFINITION,
  QUIET_HOURS_DEFINITION,
  SHORT_LINK_BASE_DEFINITION,
} from './marketing.ts';
import { EVAL_SETTING_DEFINITIONS } from './knowledge-gate.ts';
import { OPS_SETTING_DEFINITIONS } from './ops.ts';
import { ENDPOINT_DEFINITIONS } from './integration-endpoints.ts';
import { AI_SETTING_DEFINITIONS } from './ai.ts';
import {
  FILE_POLICY_DEFAULTS,
  FILES_ALLOWED_TYPES,
  FILES_ANTIVIRUS,
  FILES_MAX_UPLOAD_MB,
} from './files.ts';
import { CALL_FOLLOW_UP_DEFAULT, CALL_FOLLOW_UP_KEY } from './call-follow-up.ts';
import { MONITOR_NOTICE_DEFINITION } from './call-monitor.ts';
import { PRODUCTION_SAMPLING_DEFINITION } from './eval-production.ts';
import { QUALITY_DRIFT_DEFINITION } from './eval-drift.ts';
import { ROOM_POLICY_DEFINITIONS } from './meet-policy.ts';
import { SMART_PUBLISH_DEFINITION } from './smart-publish.ts';
import {
  RECORDING_RETENTION_DEFAULT,
  RECORDING_RETENTION_KEY,
  TRANSCRIPTION_QUEUES_DEFAULT,
  TRANSCRIPTION_QUEUES_KEY,
} from './call-recording.ts';
import { CONNECTION_TEST_MODE_KEY, CONNECTION_TEST_MODES } from './call-connection-test.ts';
import { BROADCAST_CAP_DEFAULT, BROADCAST_CAP_KEY } from './broadcast-cap.ts';
import { CANNED_REPLIES_KEY } from './canned-replies.ts';
import { CHANNEL_FORMATS_DEFAULT, CHANNEL_FORMATS_KEY } from './channel-formats.ts';
import { CHANNEL_PROXY_KEY } from './channel-proxy.ts';
import { CHANNEL_RATE_LIMITS_KEY } from './channel-rate-limits.ts';
import { CRM_LIST_DEFINITIONS } from './crm-lists.ts';
import { LEAD_SCORING_KEY, LEAD_SCORING_TEST } from './lead-scoring.ts';
import { ASSIGNMENT_RULES_KEY, ASSIGNMENT_RULES_TEST } from './assignment-rules.ts';
import { PIPELINES_KEY } from './pipelines.ts';
import { TASK_FORMS_KEY } from './task-forms.ts';
import { featureFlag } from './features.ts';

export type { SettingDefinition, Sensitivity, ValueType } from './definition.ts';
export { SETTING_KEY, valueSchema } from './value-schema.ts';

/** `chnl.account` ids (uuid) that send user notifications; unset = that channel is skipped. */
export const NOTIFY_EMAIL_ACCOUNT = 'notify.email_account';
export const NOTIFY_BALE_ACCOUNT = 'notify.bale_account';
/** First-response time of an inbound conversation, in the tenant's working time (T-206). */
export const INBOX_FIRST_RESPONSE = 'inbox.first_response';

/** Platform settings. Feature tasks add their own keys next to the code that reads them. */
export const CATALOG: readonly SettingDefinition[] = [
  {
    key: 'org.locale',
    valueType: 'enum',
    options: ['fa', 'en'],
    scope: 'tenant',
    sensitivity: 'normal',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: 'fa',
    labelFa: 'زبان پیش‌فرض سازمان',
  },
  {
    key: 'org.week_start',
    valueType: 'enum',
    options: ['saturday', 'sunday', 'monday'],
    scope: 'tenant',
    sensitivity: 'normal',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: 'saturday',
    labelFa: 'نخستین روز هفته',
  },
  {
    key: LEAD_SCORING_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'critical',
    requiresRestart: false,
    testAction: LEAD_SCORING_TEST,
    requiredPermission: 'admin.settings.change',
    labelFa: 'قواعد امتیازدهی سرنخ',
  },
  {
    key: ASSIGNMENT_RULES_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'critical',
    requiresRestart: false,
    testAction: ASSIGNMENT_RULES_TEST,
    requiredPermission: 'admin.settings.change',
    labelFa: 'تخصیص سرنخ و فرصت بر پایهٔ گروه مشتری',
  },
  {
    key: PIPELINES_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'critical',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    labelFa: 'خطوط فروش و مراحل معامله',
  },
  {
    key: TASK_FORMS_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'critical',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    labelFa: 'فرم‌های وظایف فرایند',
  },
  {
    key: NOTIFY_EMAIL_ACCOUNT,
    valueType: 'string',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    labelFa: 'حساب ایمیل ارسال اعلان‌ها',
  },
  {
    key: NOTIFY_BALE_ACCOUNT,
    valueType: 'string',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    labelFa: 'حساب بله ارسال اعلان‌ها',
  },
  {
    key: FILES_MAX_UPLOAD_MB,
    valueType: 'int',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: FILE_POLICY_DEFAULTS.maxUploadMb,
    labelFa: 'بیشینهٔ حجم فایل پیوست (مگابایت)',
  },
  {
    key: FILES_ALLOWED_TYPES,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: FILE_POLICY_DEFAULTS.allowedTypes,
    labelFa: 'انواع مجاز فایل پیوست',
  },
  {
    key: FILES_ANTIVIRUS,
    valueType: 'enum',
    options: ['off', 'clamav'],
    scope: 'tenant',
    sensitivity: 'critical',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: FILE_POLICY_DEFAULTS.antivirus,
    labelFa: 'اسکن آنتی‌ویروس فایل‌های پیوست',
  },
  {
    key: CHANNEL_PROXY_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    labelFa: 'پروکسی خروجی شبکه‌های اجتماعی',
  },
  {
    key: CHANNEL_RATE_LIMITS_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'normal',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    labelFa: 'سقف سرعت ارسال هر حساب کانال',
  },
  {
    key: BROADCAST_CAP_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'normal',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: BROADCAST_CAP_DEFAULT,
    labelFa: 'سقف دفعات ارسال انبوه به هر مخاطب',
  },
  {
    key: CHANNEL_FORMATS_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'normal',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: CHANNEL_FORMATS_DEFAULT,
    labelFa: 'قالب خروجی هر کانال (نسبت تصویر، محدوده امن، سقف متن)',
  },
  {
    key: INBOX_FIRST_RESPONSE,
    valueType: 'duration',
    scope: 'tenant',
    sensitivity: 'normal',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: 'PT1H',
    labelFa: 'مهلت نخستین پاسخ گفتگو (زمان کاری)',
  },
  {
    key: CANNED_REPLIES_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'normal',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: [],
    labelFa: 'پاسخ‌های آماده صندوق گفتگو',
  },
  {
    key: CALL_FOLLOW_UP_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'normal',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: CALL_FOLLOW_UP_DEFAULT,
    labelFa: 'پیگیری تماس بی‌پاسخ و تماس شکایت',
  },
  {
    key: RECORDING_RETENTION_KEY,
    valueType: 'int',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: RECORDING_RETENTION_DEFAULT,
    labelFa: 'مدت نگهداری ضبط تماس (روز)',
  },
  {
    key: TRANSCRIPTION_QUEUES_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue: TRANSCRIPTION_QUEUES_DEFAULT,
    labelFa: 'تماس‌های ضبط‌شده‌ای که رونویسی می‌شوند (همه یا صف‌های نام‌برده)',
  },
  {
    key: CONNECTION_TEST_MODE_KEY,
    valueType: 'enum',
    options: CONNECTION_TEST_MODES,
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'cti.connection.configure',
    defaultValue: 'gateway',
    labelFa: 'محل اجرای آزمون اتصال PBX',
  },
  ...AI_SETTING_DEFINITIONS,
  SHORT_LINK_BASE_DEFINITION,
  ATTRIBUTION_DEFINITION,
  QUIET_HOURS_DEFINITION,
  MONITOR_NOTICE_DEFINITION,
  SCHEDULE_FREEZE_DEFINITION,
  ...OPS_SETTING_DEFINITIONS,
  ...EVAL_SETTING_DEFINITIONS,
  PRODUCTION_SAMPLING_DEFINITION,
  QUALITY_DRIFT_DEFINITION,
  SMART_PUBLISH_DEFINITION,
  ...ROOM_POLICY_DEFINITIONS,
  ...ENDPOINT_DEFINITIONS,
  ...CRM_LIST_DEFINITIONS,
  featureFlag('feature.sales.forecast', 'سهمیه‌ها، قلمروها و پیش‌بینی فروش'),
  featureFlag('feature.marketing.ads', 'هزینهٔ تبلیغات، CAC، CPL و ROAS'),
  featureFlag('feature.marketing.attribution', 'مدل‌های انتساب درآمد به کمپین و کانال'),
  featureFlag('feature.marketing.experiments', 'آزمایش A/B عنوان، دکمه و متن'),
  featureFlag('feature.marketing.seo', 'ممیزی سئو، نقشهٔ سایت و نگاشت کلیدواژه'),
  featureFlag('feature.marketing.nurture', 'برنامه‌های پرورش مخاطب (nurture)'),
  featureFlag('feature.content.media', 'برش ویدئو، فریم و تبدیل قالب (FFmpeg)'),
  featureFlag('feature.content.transcripts', 'متن گفتار، زیرنویس فارسی و ترجمهٔ ویدئو'),
  featureFlag(
    'feature.cti.queues',
    'صف‌های مهارت‌محور، تماس برگشتی سررسیددار و تماس زمان‌بندی‌شده',
  ),
  featureFlag('feature.cti.monitor', 'نظرسنجی پس از تماس و شنود، نجوا و ورود سرپرست به تماس'),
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
];
