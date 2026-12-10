// Security sweep (T-417): every operation of docs/api/openapi.yaml with its declared permission,
// and a request body built from the route's own schema (the app's generated document), so a
// write reaches the handler's lookup instead of stopping at validation.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { BODY_OVERRIDES, TEXT_BODIES } from './sweep-bodies.ts';

const CONTRACT = resolve(import.meta.dirname, '../../../../docs/api/openapi.yaml');
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
export const EXAMPLE_ID = '00000000-0000-4000-8000-00000000abcd';

export interface Operation {
  method: string;
  path: string;
  permission: string;
}

interface Parameter {
  in: string;
  name: string;
  required?: boolean;
  schema?: Schema;
}
type PathItem = Record<
  string,
  { 'x-permission'?: string; requestBody?: unknown; parameters?: Parameter[] } | undefined
>;
interface Document {
  paths: Record<string, PathItem>;
  components?: { schemas?: Record<string, Schema> };
}

export async function contractOperations(): Promise<Operation[]> {
  const contract = parse(await readFile(CONTRACT, 'utf8')) as Document;
  return Object.entries(contract.paths).flatMap(([path, item]) =>
    METHODS.filter((method) => item[method]).map((method) => ({
      method: method.toUpperCase(),
      path,
      permission: item[method]?.['x-permission'] ?? 'undeclared',
    })),
  );
}

export interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  format?: string;
  pattern?: string;
  minLength?: number;
  minimum?: number;
  exclusiveMinimum?: number;
  minItems?: number;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  $ref?: string;
}

/** The JSON body of `method path` in the app's own document, or null when it takes none. */
export function bodyOf(
  generated: Document,
  operation: Operation,
): { type: string; body: unknown } | null {
  const requestBody = generated.paths[operation.path]?.[operation.method.toLowerCase()]
    ?.requestBody as { content?: Record<string, { schema?: Schema }> } | undefined;
  const [type, media] = Object.entries(requestBody?.content ?? {})[0] ?? [];
  if (!type || !media) return null;
  const key = `${operation.method} ${operation.path}`;
  const text = TEXT_BODIES[key];
  if (text !== undefined || !type.includes('json')) return { type, body: text ?? 'sweep' };
  const refs = (ref: string) => generated.components?.schemas?.[ref.split('/').pop() ?? ''] ?? {};
  const example = exampleOf(media.schema ?? {}, refs);
  const override = BODY_OVERRIDES[key];
  const body = override && typeof example === 'object' ? { ...example, ...override } : example;
  return { type, body };
}

/** `?name=value` for the required query parameters of `method path`, or ''. */
export function queryOf(generated: Document, operation: Operation): string {
  const parameters = generated.paths[operation.path]?.[operation.method.toLowerCase()]?.parameters;
  const required = (parameters ?? []).filter((item) => item.in === 'query' && item.required);
  const refs = () => ({});
  const pairs = required.map((item) => {
    const value = exampleOf(item.schema ?? {}, refs);
    return `${encodeURIComponent(item.name)}=${encodeURIComponent(String(value))}`;
  });
  return pairs.length ? `?${pairs.join('&')}` : '';
}

export function exampleOf(schema: Schema, refs: (ref: string) => Schema, depth = 0): unknown {
  if (depth > 8) return null;
  if (schema.$ref) return exampleOf(refs(schema.$ref), refs, depth + 1);
  if ('const' in schema) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (schema.default !== undefined) return schema.default;
  const variants = schema.anyOf ?? schema.oneOf;
  if (variants) {
    const chosen = variants.find((variant) => variant.type !== 'null') ?? variants[0] ?? {};
    return exampleOf(chosen, refs, depth + 1);
  }
  if (schema.allOf) {
    return Object.assign({}, ...schema.allOf.map((part) => exampleOf(part, refs, depth + 1)));
  }
  const type = Array.isArray(schema.type)
    ? schema.type.find((name) => name !== 'null')
    : schema.type;
  if (type === 'object' || schema.properties) return objectOf(schema, refs, depth);
  if (type === 'array') {
    const count = Math.max(schema.minItems ?? 0, 1);
    return Array.from({ length: count }, () => exampleOf(schema.items ?? {}, refs, depth + 1));
  }
  if (type === 'string') return stringOf(schema);
  if (type === 'integer' || type === 'number') {
    return Math.max(schema.minimum ?? 1, (schema.exclusiveMinimum ?? 0) + 1);
  }
  return type === 'boolean' ? false : null;
}

function objectOf(schema: Schema, refs: (ref: string) => Schema, depth: number) {
  const required = new Set(schema.required ?? []);
  const properties = Object.entries(schema.properties ?? {});
  // A patch with only optional fields still needs one field to pass "empty patch" checks.
  const entries = required.size
    ? properties.filter(([name]) => required.has(name))
    : properties.slice(0, 1);
  return Object.fromEntries(
    entries.map(([name, part]) => [name, exampleOf(part, refs, depth + 1)]),
  );
}

const FORMATS: Record<string, string> = {
  uuid: EXAMPLE_ID,
  'date-time': '2031-03-21T08:00:00.000Z',
  date: '2031-03-21',
  email: 'sweep@example.com',
  uri: 'https://example.com/sweep',
  url: 'https://example.com/sweep',
};

// Values for the regular expressions the route schemas use.
const PATTERNS: Record<string, string> = {
  '^#[0-9a-fA-F]{6}$': '#123456',
  '^\\d{1,16}(\\.\\d{1,2})?$': '1000',
};

function stringOf(schema: Schema) {
  const known = schema.format ? FORMATS[schema.format] : undefined;
  const patterned = schema.pattern ? PATTERNS[schema.pattern] : undefined;
  return known ?? patterned ?? 'sweep'.padEnd(schema.minLength ?? 0, 'x');
}
