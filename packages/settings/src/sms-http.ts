// An SMS panel the admin defines as HTTP templates (T-531, owner 2026-12-16): the whole definition —
// how to send, check health and receive, plus the panel's secrets — is one account credential
// (encrypted in `conf.secret_ref`, versioned and tested like the email settings). Templates may use
// only the placeholders below; the scheme and host of every URL are fixed text, so the address the
// SSRF guard checks is the address that is called. Presets for known panels: sms-presets.ts.
import { z } from 'zod';

export const SMS_SECRETS = ['api_key', 'username', 'password'] as const;
export type SmsSecretName = (typeof SMS_SECRETS)[number];
const SEND_VALUES = ['line', 'to', 'text', 'ref'] as const;
const POLL_VALUES = ['line', 'cursor'] as const;
const HEALTH_VALUES = ['line'] as const;
const PLACEHOLDER = /\{([a-z_]+)(?::number)?\}/g;

const path = z
  .string()
  .max(200)
  .regex(/^[\w$-]+(\.[\w$-]+)*$/);
const fieldName = z
  .string()
  .max(64)
  .regex(/^[\w.-]+$/);
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection']);
const headerName = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,64}$/)
  .refine((name) => !FORBIDDEN_HEADERS.has(name.toLowerCase()), 'header not allowed');
const templateText = z.string().max(1000);

/** http(s) URL whose scheme, host and port contain no placeholder. */
const url = z
  .string()
  .max(2000)
  .refine((value) => /^https?:\/\/[^/?#{}\s]+([/?#][^\s]*)?$/.test(value), 'fixed http(s) origin');

const body = z.strictObject({
  format: z.enum(['form', 'json']),
  fields: z
    .record(z.string().max(64), z.json())
    .refine((fields) => JSON.stringify(fields).length <= 4000, 'body template too large'),
});

const requestSchema = z.strictObject({
  method: z.enum(['GET', 'POST']),
  url,
  headers: z.record(headerName, templateText).optional(),
  body: body.optional(),
  /** Success needs HTTP 2xx and, when given, the answer's value at `path` equal to `equals`. */
  ok: z.strictObject({ path, equals: z.string().max(100) }).optional(),
});
export type SmsRequest = z.infer<typeof requestSchema>;

const inboundSchema = z.discriminatedUnion('mode', [
  /** The panel forwards each SMS to Lavin's webhook URL; field names of its query or body. */
  z.strictObject({
    mode: z.literal('webhook'),
    fields: z.strictObject({
      from: fieldName,
      text: fieldName,
      id: fieldName.optional(),
      to: fieldName.optional(),
    }),
  }),
  /** Lavin reads the panel's inbox; paths inside each item of the answer's `items` array. */
  z.strictObject({
    mode: z.literal('polling'),
    request: requestSchema,
    items: path,
    fields: z.strictObject({
      from: path,
      text: path,
      id: path.optional(),
      date: path.optional(),
      to: path.optional(),
    }),
  }),
]);

const secret = z
  .string()
  .min(1)
  .max(500)
  .regex(/^[^\s\p{Cc}]+$/u);

export const smsHttpTemplateSchema = z.strictObject({
  recipient_format: z.enum(['national', 'e164', 'international']),
  send: requestSchema.extend({ message_id: path }),
  health: requestSchema,
  inbound: inboundSchema,
});
export type SmsHttpTemplate = z.infer<typeof smsHttpTemplateSchema>;

/** Placeholder names used anywhere in a request template. */
export function placeholdersOf(request: {
  url: string;
  headers?: Record<string, string> | undefined;
  body?: unknown;
}): Set<string> {
  const text = JSON.stringify([request.url, request.headers ?? {}, request.body ?? {}]);
  return new Set([...text.matchAll(PLACEHOLDER)].map((match) => match[1] ?? ''));
}

function checkPlaceholders(
  context: z.RefinementCtx,
  input: { request: SmsRequest; allowed: readonly string[]; secrets: Set<string>; at: string },
) {
  for (const name of placeholdersOf(input.request)) {
    const isSecret = (SMS_SECRETS as readonly string[]).includes(name);
    if (!isSecret && !input.allowed.includes(name))
      context.addIssue({
        code: 'custom',
        path: [input.at],
        message: `unknown placeholder {${name}}`,
      });
    if (isSecret && !input.secrets.has(name))
      context.addIssue({ code: 'custom', path: ['secrets', name], message: 'secret missing' });
  }
}

export const smsHttpSchema = smsHttpTemplateSchema
  .extend({
    preset: z
      .enum(['smsir', 'payamak_panel', 'ghasedak', 'iranpayamak', 'ippanel', 'custom'])
      .default('custom'),
    secrets: z.strictObject({
      api_key: secret.optional(),
      username: secret.optional(),
      password: secret.optional(),
    }),
    line: z.string().regex(/^\+?\d{3,20}$/),
  })
  .superRefine((definition, context) => {
    const secrets = new Set(Object.keys(definition.secrets));
    const { send, health, inbound } = definition;
    checkPlaceholders(context, { request: send, allowed: SEND_VALUES, secrets, at: 'send' });
    checkPlaceholders(context, { request: health, allowed: HEALTH_VALUES, secrets, at: 'health' });
    if (inbound.mode !== 'polling') return;
    const request = inbound.request;
    checkPlaceholders(context, { request, allowed: POLL_VALUES, secrets, at: 'inbound' });
    if (placeholdersOf(request).has('cursor') && !inbound.fields.id)
      context.addIssue({ code: 'custom', path: ['inbound'], message: '{cursor} needs fields.id' });
  });
export type SmsHttpDefinition = z.infer<typeof smsHttpSchema>;

/** Every URL a definition calls (send, health and the polling request). */
export function smsHttpUrls(definition: SmsHttpTemplate): string[] {
  const { send, health, inbound } = definition;
  return [send.url, health.url, ...(inbound.mode === 'polling' ? [inbound.request.url] : [])];
}

/** Building blocks the other admin-defined HTTP connectors share (T-509). */
export {
  path as answerPathSchema,
  headerName as headerNameSchema,
  requestSchema as httpRequestSchema,
  templateText as templateTextSchema,
};
