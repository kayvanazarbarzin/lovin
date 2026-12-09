// User-task forms (E08.F4, T-115) as one versioned, approved tenant setting: a small JSON Schema
// subset per user task, keyed `<processKey>:<taskKey>`. Flat fields only, so the same schema drives
// the RTL form in packages/ui and the server check before a Flowable task is completed. A task
// pins the form it was created with, so publishing a new version never changes open tasks.
import { z } from 'zod';
import { labelIn, localizedLabel, optionalLabelIn, type LabelLocale } from './labels.ts';

export const TASK_FORMS_KEY = 'bpm.task_forms';

const FIELD_NAME = /^[a-zA-Z][\w]{0,40}$/;
const FORM_KEY = /^[A-Za-z_][\w.-]{0,63}:[A-Za-z_][\w.-]{0,63}$/;

const field = z
  .strictObject({
    type: z.enum(['string', 'number', 'integer', 'boolean']),
    /** `{ fa, en? }` (T-352); a plain string from before still loads as Persian. */
    title: localizedLabel(100),
    description: localizedLabel(500, z.string().max(500)).optional(),
    /** string only: the allowed values (rendered as a select). */
    enum: z.array(z.string().min(1).max(100)).min(1).max(50).optional(),
    /** string only: `date` = a calendar day `YYYY-MM-DD` (Jalali in the UI). */
    format: z.literal('date').optional(),
    minLength: z.int().min(0).max(2000).optional(),
    maxLength: z.int().min(1).max(2000).optional(),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
  })
  .superRefine((value, context) => {
    const problem = (message: string) => context.addIssue({ code: 'custom', message });
    const text = value.type === 'string';
    if (!text && (value.enum || value.format || value.minLength !== undefined))
      problem('enum, format and lengths apply to string fields only');
    if (!text && value.maxLength !== undefined) problem('maxLength applies to string fields only');
    const numeric = value.type === 'number' || value.type === 'integer';
    if (!numeric && (value.minimum !== undefined || value.maximum !== undefined))
      problem('minimum and maximum apply to number fields only');
  });

export const taskFormSchema = z
  .strictObject({
    type: z.literal('object'),
    title: localizedLabel(100, z.string().max(100)).optional(),
    properties: z
      .record(z.string().regex(FIELD_NAME), field)
      .refine((value) => Object.keys(value).length > 0 && Object.keys(value).length <= 30, {
        message: 'a form has 1 to 30 fields',
      })
      .refine((value) => !Object.hasOwn(value, 'outcome'), 'outcome is set by the target column'),
    required: z.array(z.string()).max(30).optional(),
    additionalProperties: z.literal(false).optional(),
  })
  .refine(
    (value) => (value.required ?? []).every((name) => Object.hasOwn(value.properties, name)),
    'required names unknown fields',
  );

export const taskFormsSchema = z.strictObject({
  forms: z.record(z.string().regex(FORM_KEY), taskFormSchema),
});

export type TaskForm = z.infer<typeof taskFormSchema>;
export type TaskFormField = TaskForm['properties'][string];
export type TaskForms = z.infer<typeof taskFormsSchema>;

export const taskFormKey = (processKey: string, taskKey: string) => `${processKey}:${taskKey}`;

function fieldSchema(spec: TaskFormField): z.ZodType {
  if (spec.type === 'boolean') return z.boolean();
  if (spec.type === 'string') {
    if (spec.enum) return z.enum(spec.enum as [string, ...string[]]);
    if (spec.format === 'date') return z.iso.date();
    return z
      .string()
      .min(spec.minLength ?? 0)
      .max(spec.maxLength ?? 2000);
  }
  const base = spec.type === 'integer' ? z.int() : z.number();
  return base.min(spec.minimum ?? -Number.MAX_VALUE).max(spec.maximum ?? Number.MAX_VALUE);
}

/** Zod schema of the data a form accepts: only its fields, required ones present. */
export function formDataSchema(form: TaskForm) {
  const required = new Set(form.required ?? []);
  const shape = Object.fromEntries(
    Object.entries(form.properties).map(([name, spec]) => {
      const schema = fieldSchema(spec);
      return [name, required.has(name) ? schema : schema.optional()];
    }),
  );
  return z.strictObject(shape);
}

/** The form as plain JSON Schema with its titles and descriptions in `locale` (Persian fallback). */
export function formIn(form: TaskForm, locale: LabelLocale): TaskForm {
  const properties = Object.fromEntries(
    Object.entries(form.properties).map(([name, spec]) => {
      const { description, ...rest } = spec;
      const text = optionalLabelIn(description, locale);
      const title = labelIn(spec.title, locale);
      return [name, { ...rest, title, ...(text === undefined ? {} : { description: text }) }];
    }),
  );
  const title = optionalLabelIn(form.title, locale);
  return { ...form, ...(title === undefined ? {} : { title }), properties };
}

/** Flowable REST variable type of each field (a `date` field is a `localDate`). */
export function variableTypes(form: TaskForm): Record<string, string> {
  return Object.fromEntries(
    Object.entries(form.properties).map(([name, spec]) => {
      if (spec.format === 'date') return [name, 'localDate'];
      if (spec.type === 'number') return [name, 'double'];
      if (spec.type === 'integer') return [name, 'long'];
      return [name, spec.type];
    }),
  );
}
