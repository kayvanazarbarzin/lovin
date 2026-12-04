// Setting definitions live in code and are mirrored into conf.definition (FK target of
// conf.value). Every value is parsed here before a version is stored.
import { z } from 'zod';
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
import { CANNED_REPLIES_KEY, cannedRepliesSchema } from './canned-replies.ts';
import { CHANNEL_PROXY_KEY, channelProxySchema } from './channel-proxy.ts';
import { CHANNEL_RATE_LIMITS_KEY, channelRateLimitsSchema } from './channel-rate-limits.ts';
import { LEAD_SCORING_KEY, LEAD_SCORING_TEST, leadScoringSchema } from './lead-scoring.ts';
import { PIPELINES_KEY, pipelinesSchema } from './pipelines.ts';
import { TASK_FORMS_KEY, taskFormsSchema } from './task-forms.ts';

export type ValueType =
  'string' | 'int' | 'bool' | 'json' | 'duration' | 'url' | 'secret_ref' | 'enum';
export type Sensitivity = 'normal' | 'sensitive' | 'critical';

export interface SettingDefinition {
  key: string;
  valueType: ValueType;
  /** `global`: one value for the installation; `tenant`: one value per tenant. */
  scope: 'global' | 'tenant';
  /** `critical` values need a second approver before they become active. */
  sensitivity: Sensitivity;
  requiresRestart: boolean;
  /** Registered test hook run before activation, e.g. `channels.test_connection`. */
  testAction?: string;
  /** Needed in addition to admin.settings.view/change to see or change this key. */
  requiredPermission: string;
  defaultValue?: unknown;
  /** Allowed values of an `enum` setting. */
  options?: readonly [string, ...string[]];
  labelFa: string;
}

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
  {
    key: 'ops.log_level',
    valueType: 'enum',
    options: ['error', 'warn', 'info', 'debug'],
    scope: 'global',
    sensitivity: 'sensitive',
    requiresRestart: true,
    requiredPermission: 'admin.deploy.request',
    defaultValue: 'info',
    labelFa: 'سطح ثبت رویدادها',
  },
  {
    key: 'ops.public_base_url',
    valueType: 'url',
    scope: 'global',
    sensitivity: 'critical',
    requiresRestart: true,
    requiredPermission: 'admin.deploy.request',
    labelFa: 'نشانی عمومی سامانه',
  },
];

/** Per-key value schemas for `json` and `int` settings that need more than the base type. */
const KEY_SCHEMAS: Record<string, z.ZodType> = {
  [FILES_MAX_UPLOAD_MB]: maxUploadSchema,
  [FILES_ALLOWED_TYPES]: allowedTypesSchema,
  [LEAD_SCORING_KEY]: leadScoringSchema,
  [PIPELINES_KEY]: pipelinesSchema,
  [TASK_FORMS_KEY]: taskFormsSchema,
  [CHANNEL_PROXY_KEY]: channelProxySchema,
  [CHANNEL_RATE_LIMITS_KEY]: channelRateLimitsSchema,
  [CANNED_REPLIES_KEY]: cannedRepliesSchema,
  [CALL_FOLLOW_UP_KEY]: callFollowUpSchema,
  [RECORDING_RETENTION_KEY]: recordingRetentionSchema,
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
      return z.string().regex(DURATION, 'ISO 8601 duration expected');
    case 'url':
      return z.url({ protocol: /^(https?|ldaps?)$/ }).max(2000);
    case 'secret_ref':
      return z.string().max(128).regex(SETTING_KEY, 'secret name expected');
    case 'enum':
      if (!definition.options) throw new Error(`${definition.key}: enum without options`);
      return z.enum(definition.options);
  }
}

/** Upserts the definitions into conf.definition; required permissions must already be seeded. */
export async function syncDefinitions(
  db: { query(text: string, values: unknown[]): Promise<unknown> },
  definitions: readonly SettingDefinition[],
): Promise<void> {
  const rows = definitions.map((definition) => ({
    key: definition.key,
    namespace: definition.key.split('.')[0],
    value_type: definition.valueType,
    json_schema: definition.options ? { enum: definition.options } : null,
    scope: definition.scope,
    sensitivity: definition.sensitivity,
    requires_restart: definition.requiresRestart,
    test_action: definition.testAction ?? null,
    required_perm: definition.requiredPermission,
    default_value: definition.defaultValue ?? null,
    label_fa: definition.labelFa,
  }));
  await db.query(
    `INSERT INTO conf.definition
     SELECT * FROM jsonb_populate_recordset(NULL::conf.definition, $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET namespace = excluded.namespace,
       value_type = excluded.value_type, json_schema = excluded.json_schema, scope = excluded.scope,
       sensitivity = excluded.sensitivity, requires_restart = excluded.requires_restart,
       test_action = excluded.test_action, required_perm = excluded.required_perm,
       default_value = excluded.default_value, label_fa = excluded.label_fa`,
    [JSON.stringify(rows)],
  );
}
