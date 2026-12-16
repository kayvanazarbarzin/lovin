// Reads an admin-defined ERP (T-509, SALE-011): logs in when the definition says so, then reads
// every page of each defined entity through the guarded template call of `@lavin/http` (https to
// public addresses only, no redirects, 4 MiB per answer). Each outbound call reports to `onCall`
// once, after it (the caller writes the audit row); any failure throws, so the caller keeps the
// data it had. Errors carry only the step and a short code — never a URL, body or secret.
import {
  checkedAnswer,
  parseJson,
  templateCall,
  TemplateCallError,
  textAt,
  valueAt,
  type TemplateRequest,
  type Values,
} from '@lavin/http';
import {
  ERP_ENTITIES,
  type ErpEntity,
  type ErpEntityDefinition,
  type ErpHttpDefinition,
} from '@lavin/settings';
import { parseXml } from './xml.ts';

const MAX_ANSWER = 4 * 1024 * 1024;
const MAX_PAGES = 500;
const MAX_TEXT = 500;

export class ErpReadError extends Error {}

export interface ErpCall {
  step: ErpEntity | 'login';
  page: number;
  ok: boolean;
  items: number;
  /** A short code such as `customer failed: 401`; null on success. */
  detail: string | null;
}

export interface ErpReadOptions {
  internalHosts?: readonly string[] | undefined;
  timeoutMs?: number | undefined;
  onCall: (call: ErpCall) => Promise<void>;
  /** Only the first page of each entity (the admin's connection test). */
  firstPageOnly?: boolean | undefined;
}

export interface ErpRow {
  id: string;
  fields: Record<string, string>;
}
export type ErpSnapshot = Partial<Record<ErpEntity, ErpRow[]>>;

interface Session {
  values: Values;
  header: { name: string; value: string } | null;
}

/** The secrets that are set, as template values. */
function secretValues(definition: ErpHttpDefinition): Values {
  return Object.fromEntries(
    Object.entries(definition.secrets).filter((entry): entry is [string, string] => !!entry[1]),
  );
}

const parserOf = (answer: 'json' | 'xml') => (answer === 'xml' ? parseXml : parseJson);

const detailOf = (error: unknown, step: string) =>
  error instanceof TemplateCallError || error instanceof ErpReadError
    ? error.message
    : `${step} failed`;

async function logged<T extends unknown[]>(
  options: ErpReadOptions,
  where: { step: ErpCall['step']; page: number },
  run: () => Promise<T>,
): Promise<T> {
  try {
    const result = await run();
    await options.onCall({ ...where, ok: true, items: result.length, detail: null });
    return result;
  } catch (error) {
    const detail = detailOf(error, where.step);
    await options.onCall({ ...where, ok: false, items: 0, detail });
    throw new ErpReadError(detail);
  }
}

const callOptions = (options: ErpReadOptions) => ({
  internalHosts: options.internalHosts,
  timeoutMs: options.timeoutMs,
  maxAnswerBytes: MAX_ANSWER,
});

async function loginSession(definition: ErpHttpDefinition, options: ErpReadOptions) {
  const auth = definition.auth;
  if (auth.mode !== 'login') throw new Error('not a login');
  const values = secretValues(definition);
  let session: string | null = null;
  await logged(options, { step: 'login', page: 1 }, async () => {
    const answer = await templateCall(
      'login',
      { request: auth.request, values },
      callOptions(options),
    );
    const parsed = checkedAnswer('login', { request: auth.request, answer }, parserOf(auth.answer));
    session =
      auth.session.from === 'cookie'
        ? answer.cookies.join('; ')
        : textAt(parsed, auth.session.path);
    if (!session) throw new ErpReadError('login failed: no session');
    return [];
  });
  return { values: { ...values, session: session ?? '' }, header: auth.header };
}

async function sessionFor(
  definition: ErpHttpDefinition,
  options: ErpReadOptions,
): Promise<Session> {
  const auth = definition.auth;
  const values = secretValues(definition);
  if (auth.mode === 'login') return loginSession(definition, options);
  if (auth.mode === 'header') return { values, header: auth.header };
  if (auth.mode === 'none') return { values, header: null };
  const pair = `${definition.secrets.username ?? ''}:${definition.secrets.password ?? ''}`;
  const basic = `Basic ${Buffer.from(pair, 'utf8').toString('base64')}`;
  return { values, header: { name: 'Authorization', value: basic } };
}

function withHeader(request: TemplateRequest, header: Session['header']): TemplateRequest {
  return header
    ? { ...request, headers: { ...request.headers, [header.name]: header.value } }
    : request;
}

async function readPage(
  input: { entity: ErpEntity; definition: ErpEntityDefinition; session: Session; page: number },
  options: ErpReadOptions,
): Promise<unknown[]> {
  const { entity, definition, session, page } = input;
  const size = definition.paging?.size;
  const values = size
    ? {
        ...session.values,
        page: String(page),
        offset: String((page - 1) * size),
        page_size: String(size),
      }
    : session.values;
  const request = withHeader(definition.request, session.header);
  const answer = await templateCall(entity, { request, values }, callOptions(options));
  const parsed = checkedAnswer(entity, { request, answer }, parserOf(definition.answer));
  const found = definition.items ? valueAt(parsed, definition.items) : parsed;
  if (Array.isArray(found)) return found;
  // XML has no lists: one item is an element, none is a missing or empty one.
  if (definition.answer === 'xml' && parsed !== null)
    return found === undefined || found === '' ? [] : [found];
  throw new ErpReadError(`${entity} failed: no items`);
}

function rowOf(entity: ErpEntity, item: unknown, fields: Record<string, string | undefined>) {
  const id = textAt(item, fields['id'] ?? '');
  if (!id) throw new ErpReadError(`${entity} failed: item without id`);
  const values: Record<string, string> = {};
  for (const [name, path] of Object.entries(fields)) {
    const value = name === 'id' || !path ? null : textAt(item, path);
    if (value !== null) values[name] = value.trim().slice(0, MAX_TEXT);
  }
  return { id: id.trim().slice(0, MAX_TEXT), fields: values };
}

async function readEntity(
  input: { entity: ErpEntity; definition: ErpEntityDefinition; session: Session },
  options: ErpReadOptions,
): Promise<ErpRow[]> {
  const rows = new Map<string, ErpRow>();
  const size = input.definition.paging?.size;
  for (let page = 1; ; page += 1) {
    const items = await logged(options, { step: input.entity, page }, async () => {
      const found = await readPage({ ...input, page }, options);
      for (const item of found) {
        const row = rowOf(input.entity, item, input.definition.fields);
        rows.set(row.id, row);
      }
      return found;
    });
    if (!size || options.firstPageOnly || items.length < size) break;
    if (page >= MAX_PAGES) throw new ErpReadError(`${input.entity} failed: too many pages`);
  }
  return [...rows.values()];
}

/** Every defined entity, read in full (or its first page for a test). */
export async function readErp(
  definition: ErpHttpDefinition,
  options: ErpReadOptions,
): Promise<ErpSnapshot> {
  const session = await sessionFor(definition, options);
  const snapshot: ErpSnapshot = {};
  for (const entity of ERP_ENTITIES) {
    const entityDefinition = definition[entity];
    if (entityDefinition)
      snapshot[entity] = await readEntity(
        { entity, definition: entityDefinition, session },
        options,
      );
  }
  return snapshot;
}
