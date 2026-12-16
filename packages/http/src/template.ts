// Rendering of an admin-defined HTTP request (T-531 SMS panels, T-508 ad platforms, T-509 ERP):
// only the fixed placeholders expand (`{name}`, or `{name:number}` as a whole JSON value); URL
// values are URL-encoded, XML body values XML-escaped, header values may not break the line.
// Answer paths are dot paths with numeric indexes, keys matched without case (vendors' docs and
// SDKs disagree on key casing).

export type Values = Readonly<Record<string, string>>;

/** The request shape the admin forms validate (`@lavin/settings` sms-http / erp-http). */
export interface TemplateRequest {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string> | undefined;
  body?:
    | { format: 'form' | 'json'; fields: Record<string, unknown> }
    | { format: 'xml'; text: string }
    | undefined;
  /** Success needs HTTP 2xx and, when given, the answer's value at `path` equal to `equals`. */
  ok?: { path: string; equals: string } | undefined;
}

export interface RenderedRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: { contentType: string; text: string };
}

const TOKEN = /\{([a-z_]+)(:number)?\}/g;
const WHOLE_NUMBER = /^\{([a-z_]+):number\}$/;
const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

export class TemplateError extends Error {}

function valueOf(values: Values, name: string): string {
  const value = values[name];
  if (value === undefined) throw new TemplateError(`no value for {${name}}`);
  return value;
}

function expand(text: string, values: Values, encode: (value: string) => string = (v) => v) {
  return text.replace(TOKEN, (_match, name: string) => encode(valueOf(values, name)));
}

const xmlEscape = (value: string) => value.replace(/[&<>"']/g, (char) => XML_ESCAPES[char] ?? '');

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

function renderBody(body: NonNullable<TemplateRequest['body']>, values: Values) {
  if (body.format === 'xml')
    return { contentType: 'text/xml; charset=utf-8', text: expand(body.text, values, xmlEscape) };
  const fields = renderJson(body.fields, values) as Record<string, unknown>;
  if (body.format === 'json')
    return { contentType: 'application/json', text: JSON.stringify(fields) };
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(fields))
    form.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  return { contentType: 'application/x-www-form-urlencoded', text: form.toString() };
}

const hasHeader = (headers: Record<string, string>, name: string) =>
  Object.keys(headers).some((key) => key.toLowerCase() === name);

export function renderRequest(request: TemplateRequest, values: Values): RenderedRequest {
  const headers: Record<string, string> = {};
  for (const [name, template] of Object.entries(request.headers ?? {})) {
    const value = expand(template, values);
    if (/[\r\n]/.test(value)) throw new TemplateError(`header ${name} breaks the line`);
    headers[name] = value;
  }
  const body = request.body ? renderBody(request.body, values) : undefined;
  // SOAP 1.2 wants application/soap+xml: an XML body keeps the admin's content type.
  const keepType = request.body?.format === 'xml' && hasHeader(headers, 'content-type');
  if (body && !keepType) headers['content-type'] = body.contentType;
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
