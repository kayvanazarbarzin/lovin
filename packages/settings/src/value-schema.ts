// Value schemas of settings (split from catalog.ts): every value is parsed with its definition's
// schema before a version is stored. Keys that need more than their base type map to their own.
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';
import { scheduleFreezeSchema, SCHEDULE_FREEZE_DEFINITION } from './content-schedule.ts';
import { EVAL_SCHEMAS } from './knowledge-gate.ts';
import { OPS_SCHEMAS } from './ops.ts';
import { ENDPOINT_SCHEMAS } from './integration-endpoints.ts';
import {
  AI_FIRST_RESPONDER_KEY,
  aiFirstResponderSchema,
  AI_MODELS_KEY,
  AI_REFUSAL_TOPICS_KEY,
  AI_REMOTE_PROVIDER_KEY,
  AI_STT_MINUTES_KEY,
  aiModelsSchema,
  aiRefusalTopicsSchema,
  aiRemoteProviderSchema,
  aiSttMinutesSchema,
} from './ai.ts';
import {
  allowedTypesSchema,
  FILES_ALLOWED_TYPES,
  FILES_MAX_UPLOAD_MB,
  maxUploadSchema,
} from './files.ts';
import { CALL_FOLLOW_UP_KEY, callFollowUpSchema } from './call-follow-up.ts';
import { SALES_VAT_KEY, salesVatSchema } from './sales-vat.ts';
import { CONTENT_VIDEO_LIMITS_KEY, contentVideoLimitsSchema } from './content-video.ts';
import { MONITOR_NOTICE_KEY, monitorNoticeSchema } from './call-monitor.ts';
import { VOICE_BOT_KEY, voiceBotSchema } from './voice-bot.ts';
import { PRODUCTION_SAMPLING_KEY, productionSamplingSchema } from './eval-production.ts';
import { QUALITY_DRIFT_KEY, qualityDriftSchema } from './eval-drift.ts';
import {
  MAX_MINUTES_CUSTOMER_KEY,
  MAX_MINUTES_INTERNAL_KEY,
  meetingMinutesSchema,
  RECORDING_DAYS_KEY,
  recordingDaysSchema,
} from './meet-policy.ts';
import { SMART_PUBLISH_KEY, smartPublishSchema } from './smart-publish.ts';
import {
  RECORDING_RETENTION_KEY,
  recordingRetentionSchema,
  TRANSCRIPTION_QUEUES_KEY,
  transcriptionQueuesSchema,
} from './call-recording.ts';
import { BROADCAST_CAP_KEY, broadcastCapSchema } from './broadcast-cap.ts';
import { CANNED_REPLIES_KEY, cannedRepliesSchema } from './canned-replies.ts';
import { CHANNEL_FORMATS_KEY, channelFormatsSchema } from './channel-formats.ts';
import { CHANNEL_PROXY_KEY, channelProxySchema } from './channel-proxy.ts';
import { CHANNEL_RATE_LIMITS_KEY, channelRateLimitsSchema } from './channel-rate-limits.ts';
import { CRM_LIST_SCHEMAS } from './crm-lists.ts';
import { ASSIGNMENT_RULES_KEY, assignmentRulesSchema } from './assignment-rules.ts';
import { LEAD_SCORING_KEY, leadScoringSchema } from './lead-scoring.ts';
import {
  ATTRIBUTION_KEY,
  attributionSchema,
  QUIET_HOURS_KEY,
  quietHoursSchema,
} from './marketing.ts';
import { PIPELINES_KEY, pipelinesSchema } from './pipelines.ts';
import { TASK_FORMS_KEY, taskFormsSchema } from './task-forms.ts';

export const SETTING_KEY = /^[a-z_]+(\.[a-z0-9_]+)+$/;
const DURATION = /^P(?=\d|T\d)(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+S)?)?$/;

/** Per-key value schemas for `json`, `int` and `url` settings that need more than the base type. */
const KEY_SCHEMAS: Record<string, z.ZodType> = {
  [FILES_MAX_UPLOAD_MB]: maxUploadSchema,
  [FILES_ALLOWED_TYPES]: allowedTypesSchema,
  [LEAD_SCORING_KEY]: leadScoringSchema,
  [ASSIGNMENT_RULES_KEY]: assignmentRulesSchema,
  [PIPELINES_KEY]: pipelinesSchema,
  [TASK_FORMS_KEY]: taskFormsSchema,
  [CHANNEL_PROXY_KEY]: channelProxySchema,
  [CHANNEL_RATE_LIMITS_KEY]: channelRateLimitsSchema,
  [BROADCAST_CAP_KEY]: broadcastCapSchema,
  [SALES_VAT_KEY]: salesVatSchema,
  [CONTENT_VIDEO_LIMITS_KEY]: contentVideoLimitsSchema,
  [CHANNEL_FORMATS_KEY]: channelFormatsSchema,
  [SCHEDULE_FREEZE_DEFINITION.key]: scheduleFreezeSchema,
  [CANNED_REPLIES_KEY]: cannedRepliesSchema,
  [CALL_FOLLOW_UP_KEY]: callFollowUpSchema,
  [RECORDING_RETENTION_KEY]: recordingRetentionSchema,
  [TRANSCRIPTION_QUEUES_KEY]: transcriptionQueuesSchema,
  [MONITOR_NOTICE_KEY]: monitorNoticeSchema,
  [VOICE_BOT_KEY]: voiceBotSchema,
  [AI_MODELS_KEY]: aiModelsSchema,
  [AI_REMOTE_PROVIDER_KEY]: aiRemoteProviderSchema,
  [AI_REFUSAL_TOPICS_KEY]: aiRefusalTopicsSchema,
  [AI_FIRST_RESPONDER_KEY]: aiFirstResponderSchema,
  [AI_STT_MINUTES_KEY]: aiSttMinutesSchema,
  [ATTRIBUTION_KEY]: attributionSchema,
  [QUIET_HOURS_KEY]: quietHoursSchema,
  ...ENDPOINT_SCHEMAS,
  ...OPS_SCHEMAS,
  ...EVAL_SCHEMAS,
  [PRODUCTION_SAMPLING_KEY]: productionSamplingSchema,
  [QUALITY_DRIFT_KEY]: qualityDriftSchema,
  [SMART_PUBLISH_KEY]: smartPublishSchema,
  [MAX_MINUTES_INTERNAL_KEY]: meetingMinutesSchema,
  [MAX_MINUTES_CUSTOMER_KEY]: meetingMinutesSchema,
  [RECORDING_DAYS_KEY]: recordingDaysSchema,
  ...CRM_LIST_SCHEMAS,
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
