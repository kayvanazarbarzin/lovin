// Reads an admin-defined ERP (T-509, SALE-011): logs in when the definition says so, then reads
// every page of each defined entity through the guarded template call of `@lavin/http` (https to
// public addresses only, no redirects, 4 MiB per answer). Each outbound call reports to `onCall`
// once, after it (the caller writes the audit row); any failure throws, so the caller keeps the
// data it had. Errors carry only the step and a short code — never a URL, body or secret.
import { checkedAnswer, templateCall, textAt, valueAt } from '@lavin/http';
import {
  ERP_ENTITIES,
  type ErpEntity,
  type ErpEntityDefinition,
  type ErpHttpDefinition,
} from '@lavin/settings';
import {
  callOptions,
  ErpCallError,
  logged,
  parserOf,
  sessionFor,
  withHeader,
  type ErpCallOptions,
  type Session,
} from './session.ts';

const MAX_PAGES = 500;
const MAX_TEXT = 500;

export interface ErpReadOptions extends ErpCallOptions {
  /** Only the first page of each entity (the admin's connection test). */
  firstPageOnly?: boolean | undefined;
}

export interface ErpRow {
  id: string;
  fields: Record<string, string>;
}
export type ErpSnapshot = Partial<Record<ErpEntity, ErpRow[]>>;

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
  throw new ErpCallError(`${entity} failed: no items`);
}

function rowOf(entity: ErpEntity, item: unknown, fields: Record<string, string | undefined>) {
  const id = textAt(item, fields['id'] ?? '');
  if (!id) throw new ErpCallError(`${entity} failed: item without id`);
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
    if (page >= MAX_PAGES) throw new ErpCallError(`${input.entity} failed: too many pages`);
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
