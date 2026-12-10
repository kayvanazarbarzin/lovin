// Setting definitions live in code and are mirrored into conf.definition (FK target of
// conf.value). Every value is parsed here before a version is stored.
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';
import { SCHEDULE_FREEZE_DEFINITION, scheduleFreezeSchema } from './content-schedule.ts';
import { SHORT_LINK_BASE_DEFINITION } from './marketing.ts';
import { EVAL_SCHEMAS, EVAL_SETTING_DEFINITIONS } from './knowledge-gate.ts';
import { OPS_SCHEMAS, OPS_SETTING_DEFINITIONS } from './ops.ts';
import { ENDPOINT_DEFINITIONS, ENDPOINT_SCHEMAS } from './integration-endpoints.ts';
import {
  AI_FIRST_RESPONDER_KEY,
  aiFirstResponderSchema,
  AI_MODELS_KEY,
  AI_REFUSAL_TOPICS_KEY,
  AI_REMOTE_PROVIDER_KEY,
  AI_SETTING_DEFINITIONS,
  aiModelsSchema,
  aiRefusalTopicsSchema,
  aiRemoteProviderSchema,
} from './ai.ts';
import {
  allowedTypesSchema,
  FILE_POLICY_DEFAULTS,
  FILES_ALLOWED_TYPES,
  FILES_ANTIVIRUS,
  FILES_MAX_UPLOAD_MB,
  maxUploadSchema,
} from './files.ts';
import {
  CALL_FOLLOW_UP_DEFAULT,
  CALL_FOLLOW_UP_KEY,
  callFollowUpSchema,
} from './call-follow-up.ts';
import {
  RECORDING_RETENTION_DEFAULT,
  RECORDING_RETENTION_KEY,
  recordingRetentionSchema,
} from './call-recording.ts';
import { CONNECTION_TEST_MODE_KEY, CONNECTION_TEST_MODES } from './call-connection-test.ts';
import { BROADCAST_CAP_DEFAULT, BROADCAST_CAP_KEY, broadcastCapSchema } from './broadcast-cap.ts';
import { CANNED_REPLIES_KEY, cannedRepliesSchema } from './canned-replies.ts';
import {
  CHANNEL_FORMATS_DEFAULT,
  CHANNEL_FORMATS_KEY,
  channelFormatsSchema,
} from './channel-formats.ts';
import { CHANNEL_PROXY_KEY, channelProxySchema } from './channel-proxy.ts';
import { CHANNEL_RATE_LIMITS_KEY, channelRateLimitsSchema } from './channel-rate-limits.ts';
import { LEAD_SCORING_KEY, LEAD_SCORING_TEST, leadScoringSchema } from './lead-scoring.ts';
import { PIPELINES_KEY, pipelinesSchema } from './pipelines.ts';
import { TASK_FORMS_KEY, taskFormsSchema } from './task-forms.ts';

export type { SettingDefinition, Sensitivity, ValueType } from './definition.ts';

/** `chnl.account` ids (uuid) that send user notifications; unset = that channel is skipped. */
export const NOTIFY_EMAIL_ACCOUNT = 'notify.email_account';
export const NOTIFY_BALE_ACCOUNT = 'notify.bale_account';
/** First-response time of an inbound conversation, in the tenant's working time (T-206). */
export const INBOX_FIRST_RESPONSE = 'inbox.first_response';

export const SETTING_KEY = /^[a-z_]+(\.[a-z0-9_]+)+$/;
const DURATION = /^P(?=\d|T\d)(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+S)?)?$/;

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
  SCHEDULE_FREEZE_DEFINITION,
  ...OPS_SETTING_DEFINITIONS,
  ...EVAL_SETTING_DEFINITIONS,
  ...ENDPOINT_DEFINITIONS,
];

/** Per-key value schemas for `json`, `int` and `url` settings that need more than the base type. */
const KEY_SCHEMAS: Record<string, z.ZodType> = {
  [FILES_MAX_UPLOAD_MB]: maxUploadSchema,
  [FILES_ALLOWED_TYPES]: allowedTypesSchema,
  [LEAD_SCORING_KEY]: leadScoringSchema,
  [PIPELINES_KEY]: pipelinesSchema,
  [TASK_FORMS_KEY]: taskFormsSchema,
  [CHANNEL_PROXY_KEY]: channelProxySchema,
  [CHANNEL_RATE_LIMITS_KEY]: channelRateLimitsSchema,
  [BROADCAST_CAP_KEY]: broadcastCapSchema,
  [CHANNEL_FORMATS_KEY]: channelFormatsSchema,
  [SCHEDULE_FREEZE_DEFINITION.key]: scheduleFreezeSchema,
  [CANNED_REPLIES_KEY]: cannedRepliesSchema,
  [CALL_FOLLOW_UP_KEY]: callFollowUpSchema,
  [RECORDING_RETENTION_KEY]: recordingRetentionSchema,
  [AI_MODELS_KEY]: aiModelsSchema,
  [AI_REMOTE_PROVIDER_KEY]: aiRemoteProviderSchema,
  [AI_REFUSAL_TOPICS_KEY]: aiRefusalTopicsSchema,
  [AI_FIRST_RESPONDER_KEY]: aiFirstResponderSchema,
  ...ENDPOINT_SCHEMAS,
  ...OPS_SCHEMAS,
  ...EVAL_SCHEMAS,
};

export function valueSchema(definition: SettingDefinition): z.ZodType {
  switch (definition.valueType) {
    case 'string':
      return z.string().max(2000);
    case 'int':
      return KEY_SCHEMAS[definition.key] ?? z.int();
    case 'bool':
      return z.boolean();
    case 'json':
      return KEY_SCHEMAS[definition.key] ?? z.json();
    case 'duration':
      return (
        KEY_SCHEMAS[definition.key] ?? z.string().regex(DURATION, 'ISO 8601 duration expected')
      );
    case 'url':
      return KEY_SCHEMAS[definition.key] ?? z.url({ protocol: /^(https?|ldaps?)$/ }).max(2000);
    case 'secret_ref':
      return z.string().max(128).regex(SETTING_KEY, 'secret name expected');
    case 'enum':
      if (!definition.options) throw new Error(`${definition.key}: enum without options`);
      return z.enum(definition.options);
  }
}
