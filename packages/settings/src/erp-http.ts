// The ERP connector the system admin defines (T-509, SALE-011; owner 2026-12-16: Rahkaran's web
// services differ per installation, so addresses and paths are the admin's, read-only for now).
// One request per entity (customers, products with prices, invoice status) whose answer — JSON, or
// XML/SOAP — holds a list of `items`; `fields` are paths inside each item. With `paging` the
// request repeats with `{page}` (from 1), `{offset}` (from 0) and `{page_size}` until a short page.
// Auth: none, Basic, a fixed header, or a login request whose session (a cookie, or a value of its
// answer) goes in one header of every request as `{session}`. Every URL shares one fixed origin.
// The whole definition, secrets included, is one `conf.secret_ref` (never returned).
import { z } from 'zod';
import {
  answerPathSchema as path,
  headerNameSchema,
  httpRequestSchema,
  placeholdersOf,
  templateTextSchema,
} from './sms-http.ts';

export const ERP_SECRETS = ['api_key', 'username', 'password'] as const;
export const ERP_ENTITIES = ['customer', 'product', 'invoice'] as const;
export type ErpEntity = (typeof ERP_ENTITIES)[number];
const PAGE_VALUES = ['page', 'offset', 'page_size'];

const xmlBody = z.strictObject({ format: z.literal('xml'), text: z.string().max(8000) });
export const erpRequestSchema = httpRequestSchema.extend({
  body: z.union([httpRequestSchema.shape.body.unwrap(), xmlBody]).optional(),
});
export type ErpRequest = z.infer<typeof erpRequestSchema>;
const answer = z.enum(['json', 'xml']).default('json');
const header = z.strictObject({ name: headerNameSchema, value: templateTextSchema });

const authSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('none') }),
  /** `Authorization: Basic` from the `username` and `password` secrets. */
  z.strictObject({ mode: z.literal('basic') }),
  /** One fixed header, for example `Authorization: Bearer {api_key}`. */
  z.strictObject({ mode: z.literal('header'), header }),
  z.strictObject({
    mode: z.literal('login'),
    request: erpRequestSchema,
    answer,
    /** The answer's cookies (`name=value; …`), or the text at `path` in its answer. */
    session: z.union([
      z.strictObject({ from: z.literal('cookie') }),
      z.strictObject({ from: z.literal('answer'), path }),
    ]),
    /** Where the session goes, for example `Cookie: {session}`. */
    header,
  }),
]);

const FIELDS = {
  customer: { id: path, name: path, code: path.optional(), phone: path.optional() },
  product: {
    id: path,
    name: path,
    code: path.optional(),
    unit: path.optional(),
    price: path.optional(),
    currency: path.optional(),
  },
  invoice: {
    id: path,
    status: path,
    number: path.optional(),
    customer_id: path.optional(),
    total: path.optional(),
    currency: path.optional(),
    date: path.optional(),
  },
} as const;

function entitySchema<T extends z.ZodRawShape>(fields: T) {
  return z.strictObject({
    request: erpRequestSchema,
    answer,
    /** Path of the item list in the answer; empty when the answer itself is the list. */
    items: path.or(z.literal('')),
    paging: z.strictObject({ size: z.number().int().min(1).max(1000) }).optional(),
    fields: z.strictObject(fields),
  });
}

export const erpHttpTemplateSchema = z.strictObject({
  auth: authSchema,
  customer: entitySchema(FIELDS.customer).optional(),
  product: entitySchema(FIELDS.product).optional(),
  invoice: entitySchema(FIELDS.invoice).optional(),
});
export type ErpHttpTemplate = z.infer<typeof erpHttpTemplateSchema>;
export type ErpEntityDefinition = NonNullable<ErpHttpTemplate[ErpEntity]>;

const secret = z
  .string()
  .min(1)
  .max(500)
  .regex(/^[^\s\p{Cc}]+$/u);
export const erpHttpSecretsSchema = z.strictObject({
  api_key: secret.optional(),
  username: secret.optional(),
  password: secret.optional(),
});

/** Every request of the definition, with the placeholders it may use besides the secrets. */
function requestsOf(definition: ErpHttpTemplate) {
  const auth = definition.auth;
  const session = auth.mode === 'login' ? ['session'] : [];
  const list: {
    at: string;
    request: { url: string; headers?: Record<string, string> | undefined; body?: unknown };
    allowed: string[];
  }[] = [];
  if (auth.mode === 'login') list.push({ at: 'auth.request', request: auth.request, allowed: [] });
  if (auth.mode === 'header' || auth.mode === 'login') {
    const headers = { [auth.header.name]: auth.header.value };
    list.push({ at: 'auth.header', request: { url: '', headers }, allowed: session });
  }
  for (const entity of ERP_ENTITIES) {
    const item = definition[entity];
    if (item)
      list.push({ at: entity, request: item.request, allowed: [...PAGE_VALUES, ...session] });
  }
  return list;
}

type Definition = ErpHttpTemplate & { secrets: z.infer<typeof erpHttpSecretsSchema> };

function checkPlaceholders(definition: Definition, context: z.RefinementCtx) {
  const secrets = new Set(Object.keys(definition.secrets));
  if (definition.auth.mode === 'basic')
    for (const name of ['username', 'password'])
      if (!secrets.has(name))
        context.addIssue({ code: 'custom', path: ['secrets', name], message: 'secret missing' });
  for (const { at, request, allowed } of requestsOf(definition))
    for (const name of placeholdersOf(request)) {
      const isSecret = (ERP_SECRETS as readonly string[]).includes(name);
      if (!isSecret && !allowed.includes(name))
        context.addIssue({ code: 'custom', path: [at], message: `unknown placeholder {${name}}` });
      if (isSecret && !secrets.has(name))
        context.addIssue({ code: 'custom', path: ['secrets', name], message: 'secret missing' });
    }
}

/** Scheme, host and port of a request URL (fixed text: placeholders sit only after the origin). */
export const erpOriginOf = (url: string) =>
  URL.parse(url.replace(/\{[^}]*\}/g, 'x'))?.origin ?? url;

/** The one origin all requests share; null when they differ or there is no request. */
export function erpOrigin(definition: ErpHttpTemplate): string | null {
  const urls = requestsOf(definition).flatMap(({ request }) => (request.url ? [request.url] : []));
  const origins = new Set(urls.map(erpOriginOf));
  return origins.size === 1 ? ([...origins][0] ?? null) : null;
}

export const erpHttpSchema = erpHttpTemplateSchema
  .extend({ secrets: erpHttpSecretsSchema })
  .superRefine((definition, context) => {
    if (!ERP_ENTITIES.some((entity) => definition[entity]))
      context.addIssue({ code: 'custom', path: ['customer'], message: 'no entity defined' });
    else if (!erpOrigin(definition))
      context.addIssue({
        code: 'custom',
        path: ['auth'],
        message: 'requests use more than one origin',
      });
    checkPlaceholders(definition, context);
  });
export type ErpHttpDefinition = z.infer<typeof erpHttpSchema>;

/** The stored definition, or null when it is not valid. */
export function parseErpHttpDefinition(text: string): ErpHttpDefinition | null {
  try {
    const parsed = erpHttpSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
