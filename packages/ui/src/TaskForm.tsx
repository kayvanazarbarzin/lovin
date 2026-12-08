'use client';
// RTL form for a BPM user task (E08.F4, T-115), drawn from the task's JSON Schema subset
// (`bpm.task_forms`). The client check only helps the user; the API validates again and answers
// 422 FORM_INVALID, whose `errors` (`form_data.<field>`) map back with `problemFieldErrors`.
import { direction, normalizePersian, t, toLatinDigits, type Locale } from '@lavin/i18n';
import { useState, type FormEvent } from 'react';
import { Button } from './Button.tsx';
import { Input } from './Input.tsx';
import { JalaliDatePicker } from './JalaliDatePicker.tsx';
import { Select } from './Select.tsx';

export interface TaskFormField {
  type: 'string' | 'number' | 'integer' | 'boolean';
  title: string;
  description?: string;
  enum?: string[];
  format?: 'date';
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

export interface TaskFormSpec {
  title?: string;
  properties: Record<string, TaskFormField>;
  required?: string[];
}

export type TaskFormData = Record<string, string | number | boolean>;
type Raw = Record<string, string | boolean>;
type Errors = Record<string, string>;

export interface TaskFormProps {
  form: TaskFormSpec;
  onSubmit: (data: TaskFormData) => void;
  /** Field errors from the server (see `problemFieldErrors`). */
  errors?: Errors;
  submitLabel?: string;
  busy?: boolean;
  locale?: Locale;
}

/** `form_data.<field>` problem errors → messages by field name. */
export function problemFieldErrors(errors: { path: string; message: string }[] = []): Errors {
  const prefix = 'form_data.';
  return Object.fromEntries(
    errors
      .filter((error) => error.path.startsWith(prefix))
      .map((error) => [error.path.slice(prefix.length).split('.')[0] ?? '', error.message]),
  );
}

function convert(spec: TaskFormField, raw: string | boolean): string | number | boolean | null {
  if (spec.type === 'boolean') return raw === true;
  const text = normalizePersian(String(raw)).trim();
  if (!text) return null;
  if (spec.type === 'string') return text;
  const value = Number(toLatinDigits(text));
  if (!Number.isFinite(value)) return Number.NaN;
  return value;
}

function fieldError(spec: TaskFormField, value: unknown, required: boolean, locale: Locale) {
  if (value === null) return required ? t('taskForm.required', {}, locale) : undefined;
  if (Number.isNaN(value)) return t('taskForm.number', {}, locale);
  if (spec.type === 'integer' && !Number.isInteger(value)) return t('taskForm.integer', {}, locale);
  return undefined;
}

/** Typed data plus client-side errors; empty optional fields are left out. */
export function readTaskForm(form: TaskFormSpec, raw: Raw, locale: Locale = 'fa') {
  const data: TaskFormData = {};
  const errors: Errors = {};
  const required = new Set(form.required ?? []);
  for (const [name, spec] of Object.entries(form.properties)) {
    const value = convert(spec, raw[name] ?? (spec.type === 'boolean' ? false : ''));
    const error = fieldError(spec, value, required.has(name), locale);
    if (error) errors[name] = error;
    else if (value !== null) data[name] = value;
  }
  return { data, errors };
}

interface FieldProps {
  name: string;
  spec: TaskFormField;
  value: string | boolean | undefined;
  error: string | undefined;
  onChange: (value: string | boolean) => void;
  locale: Locale;
}

function FieldError({ error }: { error: string | undefined }) {
  return error ? (
    <p role="alert" className="text-xs text-danger-600">
      {error}
    </p>
  ) : null;
}

function DateField({ spec, value, error, onChange }: FieldProps) {
  // A calendar day: the picker runs on UTC so its midnight instant starts with `YYYY-MM-DD`.
  const day = typeof value === 'string' && value ? `${value}T00:00:00.000Z` : '';
  return (
    <div>
      <JalaliDatePicker
        label={spec.title}
        timeZone="UTC"
        {...(day ? { value: day } : {})}
        onChange={(iso) => onChange(iso ? iso.slice(0, 10) : '')}
      />
      <FieldError error={error} />
    </div>
  );
}

function CheckboxField({ name, spec, value, onChange }: FieldProps) {
  return (
    <label className="flex items-center gap-2 text-sm text-ink">
      <input
        type="checkbox"
        name={name}
        checked={value === true}
        onChange={(event) => onChange(event.target.checked)}
      />
      {spec.title}
    </label>
  );
}

function ChoiceField({ name, spec, value, error, onChange, locale }: FieldProps) {
  return (
    <div>
      <Select
        label={spec.title}
        name={name}
        placeholder={t('taskForm.choose', {}, locale)}
        locale={locale}
        options={(spec.enum ?? []).map((option) => ({ value: option, label: option }))}
        {...(typeof value === 'string' && value ? { value } : {})}
        onValueChange={onChange}
      />
      <FieldError error={error} />
    </div>
  );
}

function Field(props: FieldProps) {
  const { name, spec, value, error, onChange } = props;
  if (spec.type === 'boolean') return <CheckboxField {...props} />;
  if (spec.format === 'date') return <DateField {...props} />;
  if (spec.enum) return <ChoiceField {...props} />;
  return (
    <Input
      label={spec.title}
      name={name}
      value={typeof value === 'string' ? value : ''}
      onChange={(event) => onChange(event.target.value)}
      inputMode={spec.type === 'string' ? undefined : 'decimal'}
      maxLength={spec.maxLength}
      {...(spec.description ? { hint: spec.description } : {})}
      {...(error ? { error } : {})}
    />
  );
}

export function TaskForm(props: TaskFormProps) {
  const { form, onSubmit, errors = {}, submitLabel, busy, locale = 'fa' } = props;
  const [raw, setRaw] = useState<Raw>({});
  const [local, setLocal] = useState<Errors>({});
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const read = readTaskForm(form, raw, locale);
    setLocal(read.errors);
    if (!Object.keys(read.errors).length) onSubmit(read.data);
  };
  return (
    <form dir={direction(locale)} noValidate onSubmit={submit} className="flex flex-col gap-4">
      {form.title ? <h3 className="text-base font-semibold text-ink">{form.title}</h3> : null}
      {Object.entries(form.properties).map(([name, spec]) => (
        <Field
          key={name}
          name={name}
          spec={spec}
          value={raw[name]}
          error={local[name] ?? errors[name]}
          onChange={(value) => setRaw((current) => ({ ...current, [name]: value }))}
          locale={locale}
        />
      ))}
      <div>
        <Button type="submit" disabled={busy}>
          {submitLabel ?? t('taskForm.submit', {}, locale)}
        </Button>
      </div>
    </form>
  );
}
