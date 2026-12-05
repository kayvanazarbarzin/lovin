// Log redactor. `redactLogObject` is pino's `formatters.log`: it rewrites values under
// secret-like keys in plain log objects; class instances (requests, errors) keep their serializers,
// so request URLs go through `redactUrl` in the request serializer. Every string value also has its
// PII (phone, national id, card, email) masked (T-307).
import { maskPii } from './pii.ts';

export const REDACTED = '[REDACTED]';
const SENSITIVE =
  /pass(word|phrase)?|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential|^value$/i;
const MAX_DEPTH = 8;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

export function redactUrl(url: string): string {
  url = url.replace(/(\/public\/sales\/documents\/)[^/?#]+/gi, '$1' + REDACTED);
  const query = url.indexOf('?');
  if (query < 0) return url;
  const params = new URLSearchParams(url.slice(query + 1));
  for (const name of new Set(params.keys())) {
    if (SENSITIVE.test(name)) params.set(name, REDACTED);
  }
  return url.slice(0, query + 1) + params.toString();
}

function redact(value: unknown, depth: number): unknown {
  if (Array.isArray(value)) {
    return depth >= MAX_DEPTH ? REDACTED : value.map((item) => redact(item, depth + 1));
  }
  if (typeof value === 'string') return maskPii(value).text;
  if (!isPlainObject(value)) return value;
  if (depth >= MAX_DEPTH) return REDACTED;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (SENSITIVE.test(key)) return [key, REDACTED];
      if (key === 'url' && typeof item === 'string') return [key, redactUrl(item)];
      return [key, redact(item, depth + 1)];
    }),
  );
}

export function redactLogObject(object: Record<string, unknown>): Record<string, unknown> {
  return redact(object, 0) as Record<string, unknown>;
}
