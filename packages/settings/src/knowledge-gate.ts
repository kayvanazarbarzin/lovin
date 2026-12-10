// Knowledge gate (T-421, ADR-009 §5, EVL-005): when on, a newly indexed document version stays out
// of retrieval until a run of the gate suite (`suite_key`, an `eval.suite.key` of the tenant) passes
// the regression gate; the previous version keeps answering meanwhile. Off by default: on CPU every
// upload would wait for a run. Changing it is a release decision (`eval.release.approve`).
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';

export const KNOWLEDGE_GATE_KEY = 'eval.knowledge_gate';

export const knowledgeGateSchema = z
  .strictObject({
    enabled: z.boolean(),
    suite_key: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{1,63}$/)
      .nullable(),
  })
  .refine((value) => !value.enabled || value.suite_key !== null, {
    message: 'an enabled knowledge gate needs suite_key',
    path: ['suite_key'],
  });
export type KnowledgeGate = z.infer<typeof knowledgeGateSchema>;

export const KNOWLEDGE_GATE_DEFAULT: KnowledgeGate = { enabled: false, suite_key: null };

export const EVAL_SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  {
    key: KNOWLEDGE_GATE_KEY,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'sensitive',
    requiresRestart: false,
    requiredPermission: 'eval.release.approve',
    defaultValue: KNOWLEDGE_GATE_DEFAULT,
    labelFa: 'ارزیابی پیش از جست‌وجوپذیر شدن اسناد دانش',
  },
];

export const EVAL_SCHEMAS: Record<string, z.ZodType> = {
  [KNOWLEDGE_GATE_KEY]: knowledgeGateSchema,
};
