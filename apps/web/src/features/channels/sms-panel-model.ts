// T-531: an admin-defined SMS panel (`sms_http`) in the channel form. The ready panels come from
// `@lavin/settings`, read by the server page and passed in (templates only, no secret); the form
// sends the account's whole definition: the template, the panel's secrets and the sending line.
export const SMS_SECRET_FIELDS = ['api_key', 'username', 'password'] as const;

/** A ready panel: the secrets it needs and its template as editable JSON. */
export interface SmsPresetChoice {
  id: string;
  secrets: readonly string[];
  template: string;
}

const field = (form: FormData, name: string) => String(form.get(name) ?? '').trim();

function templateOf(form: FormData): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(field(form, 'sms_template'));
    const object = value && typeof value === 'object' && !Array.isArray(value);
    return object ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The whole definition; `undefined` when an edit leaves the secrets and the line empty (keep the
 * stored one), null when it cannot be sent: a line without secrets, or a template that is not a
 * JSON object. */
export function smsPanelCredentials(form: FormData) {
  const typed = SMS_SECRET_FIELDS.map((name) => [name, field(form, name)] as const);
  const secrets = Object.fromEntries(typed.filter(([, value]) => value));
  const line = field(form, 'line_number');
  if (Object.keys(secrets).length === 0) return line ? null : undefined;
  const template = templateOf(form);
  if (!template) return null;
  return { ...template, preset: field(form, 'sms_preset') || 'custom', secrets, line };
}
