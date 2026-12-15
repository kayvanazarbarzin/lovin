// Rendering of an admin-defined SMS panel request (T-531): only the fixed placeholders expand
// (`{name}`, or `{name:number}` as a whole JSON value); URL values are URL-encoded, header values
// may not break the line. Answer paths are dot paths with numeric indexes, keys matched without
// case (vendors' docs and SDKs disagree on key casing).
import { nationalIranPhone } from '@lavin/i18n';
import type { SmsHttpTemplate, SmsRequest } from '@lavin/settings';

export type Values = Readonly<Record<string, string>>;

export interface RenderedRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: { contentType: string; text: string };
}

const TOKEN = /\{([a-z_]+)(:number)?\}/g;
const WHOLE_NUMBER = /^\{([a-z_]+):number\}$/;

export class TemplateError extends Error {}

function valueOf(values: Values, name: string): string {
  const value = values[name];
  if (value === undefined) throw new TemplateError(`no value for {${name}}`);
  return value;
}

function expand(text: string, values: Values, encode: (value: string) => string = (v) => v) {
  return text.replace(TOKEN, (_match, name: string) => encode(valueOf(values, name)));
}

function renderJson(value: unknown, values: Values): unknown {
  if (typeof value === 'string') {
    const number = WHOLE_NUMBER.exec(value);
    if (!number) return expand(value, values);
    const parsed = Number(valueOf(values, number[1] ?? ''));
    if (!Number.isFinite(parsed)) throw new TemplateError(`{${number[1]}} is not a number`);
    return parsed;
  }
  if (Array.isArray(value)) return value.map((item) => renderJson(item, values));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, renderJson(item, values)]),
    );
  return value;
}

function renderBody(body: NonNullable<SmsRequest['body']>, values: Values) {
  const fields = renderJson(body.fields, values) as Record<string, unknown>;
  if (body.format === 'json')
    return { contentType: 'application/json', text: JSON.stringify(fields) };
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(fields))
    form.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  return { contentType: 'application/x-www-form-urlencoded', text: form.toString() };
}

export function renderRequest(request: SmsRequest, values: Values): RenderedRequest {
  const headers: Record<string, string> = {};
  for (const [name, template] of Object.entries(request.headers ?? {})) {
    const value = expand(template, values);
    if (/[\r\n]/.test(value)) throw new TemplateError(`header ${name} breaks the line`);
    headers[name] = value;
  }
  const body = request.body ? renderBody(request.body, values) : undefined;
  if (body) headers['content-type'] = body.contentType;
  return {
    method: request.method,
    url: expand(request.url, values, encodeURIComponent),
    headers,
    ...(body ? { body } : {}),
  };
}

/** The value at a dot path (`data.messageIds.0`), keys matched without case. */
export function valueAt(root: unknown, path: string): unknown {
  let current = root;
  for (const step of path.split('.')) {
    if (Array.isArray(current)) current = current[Number(step)];
    else if (current && typeof current === 'object') {
      const entries = Object.entries(current);
      const key =
        entries.find(([name]) => name === step) ??
        entries.find(([name]) => name.toLowerCase() === step.toLowerCase());
      current = key?.[1];
    } else return undefined;
  }
  return current;
}

/** A scalar answer value as text; null for missing, objects and arrays. */
export function textAt(root: unknown, path: string): string | null {
  const value = valueAt(root, path);
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

/** An E.164 Iranian number (`+98…`) in the form the panel expects. */
export function recipientFor(e164: string, format: SmsHttpTemplate['recipient_format']): string {
  if (format === 'e164') return e164;
  if (format === 'international') return e164.replace(/^\+/, '');
  return nationalIranPhone(e164);
}

/** Unix seconds of an answer date: seconds or milliseconds, or ISO text; text without a zone is
 * Iran time (+03:30, no daylight saving since 2022). */
export function unixSeconds(value: unknown, now = Date.now()): number {
  if (typeof value === 'number' && Number.isFinite(value))
    return Math.floor(value > 1e12 ? value / 1000 : value);
  if (typeof value === 'string' && value.trim()) {
    const text = value.trim();
    if (/^\d+$/.test(text)) return unixSeconds(Number(text), now);
    const zoned = /(Z|[+-]\d{2}:?\d{2})$/.test(text) ? text : `${text.replace(' ', 'T')}+03:30`;
    const parsed = Date.parse(zoned);
    if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
  }
  return Math.floor(now / 1000);
}
