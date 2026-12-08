// Override changes (T-344): optimistic version check (If-Match; 0 = no row yet), the text keeps
// exactly the `{placeholders}` of the bundle text, then audit + i18n.translations.changed.v1 in the
// same transaction. The cache is cleared only after the commit.
import type { Access } from '@lavin/authz';
import { createEvent, writeOutbox, type Queryable } from '@lavin/events';
import { defaultText, placeholdersOf, type Locale, type MessageKey } from '@lavin/i18n';
import type { Pool, PoolClient } from 'pg';
import { transaction } from '../../db.ts';
import { writeAudit } from '../audit/index.ts';
import { TRANSLATIONS_CHANGED_EVENT, type TranslationCache } from './store.ts';

export interface Caller {
  access: Access;
  actorId: string;
  correlationId: string;
}
export interface Target {
  locale: Locale;
  key: MessageKey;
  /** The version the editor showed (If-Match). */
  expected: number;
}
export interface Entry {
  locale: Locale;
  key: string;
  text: string | null;
  version: number;
}
export type Outcome =
  | { kind: 'done'; entry: Entry }
  | { kind: 'refused'; status: 404 | 412 | 422; code: string; detail?: string };

interface Deps {
  pool: Pool;
  cache: TranslationCache;
}

/** Arabic ی/ک to Persian and NFC; digits stay as written because this is display text. */
export const normalizeText = (text: string) =>
  text.normalize('NFC').replace(/[يى]/gu, 'ی').replace(/ك/gu, 'ک').trim();

export async function saveOverride(deps: Deps, caller: Caller, target: Target, text: string) {
  const expected = placeholdersOf(defaultText(target.key, target.locale));
  if (placeholdersOf(text).join() !== expected.join()) {
    const detail = expected.map((name) => `{${name}}`).join(' ');
    return refused(422, 'PLACEHOLDER_MISMATCH', detail);
  }
  return change(deps, caller, target, text);
}

export const revertOverride = (deps: Deps, caller: Caller, target: Target) =>
  change(deps, caller, target, null);

async function change(deps: Deps, caller: Caller, target: Target, text: string | null) {
  const outcome = await transaction(deps.pool, async (tx): Promise<Outcome> => {
    const version = await write(tx, caller, target, text);
    if (version === null) return missing(tx, caller.access.tenantId, target, text);
    const entry = { locale: target.locale, key: target.key, text, version };
    await record(tx, caller, entry);
    return { kind: 'done', entry };
  });
  if (outcome.kind === 'done') deps.cache.clear(caller.access.tenantId);
  return outcome;
}

/** The new version, or null when the expected version is not the stored one. */
async function write(tx: PoolClient, caller: Caller, target: Target, text: string | null) {
  const values = [caller.access.tenantId, target.locale, target.key, text, caller.actorId];
  const { rows } =
    target.expected === 0
      ? await tx.query<{ version: string }>(
          `INSERT INTO conf.translation_override (tenant_id, locale, key, text, updated_by)
           SELECT $1, $2, $3, $4, $5 WHERE $4::text IS NOT NULL
           ON CONFLICT (tenant_id, locale, key) DO NOTHING RETURNING version`,
          values,
        )
      : await tx.query<{ version: string }>(
          `UPDATE conf.translation_override
              SET text = $4, updated_by = $5, updated_at = now(), version = version + 1
            WHERE tenant_id = $1 AND locale = $2 AND key = $3 AND version = $6
          RETURNING version`,
          [...values, target.expected],
        );
  return rows[0] ? Number(rows[0].version) : null;
}

/** Reverting a key that was never overridden is 404; any other miss is a stale version. */
async function missing(db: Queryable, tenantId: string, target: Target, text: string | null) {
  const { rowCount } = await db.query(
    'SELECT 1 FROM conf.translation_override WHERE tenant_id = $1 AND locale = $2 AND key = $3',
    [tenantId, target.locale, target.key],
  );
  if (!rowCount && text === null) return refused(404, 'TRANSLATION_NOT_OVERRIDDEN');
  return refused(412, 'VERSION_CONFLICT');
}

async function record(tx: PoolClient, caller: Caller, entry: Entry) {
  const tenantId = caller.access.tenantId;
  const overridden = entry.text !== null;
  await writeAudit(tx, {
    tenant_id: tenantId,
    actor_type: 'user',
    actor_id: caller.actorId,
    action: overridden ? 'i18n.translation.change' : 'i18n.translation.revert',
    entity_type: 'conf.translation_override',
    entity_id: `${entry.locale}:${entry.key}`,
    changes: { text: entry.text, version: entry.version },
    outcome: 'success',
    correlation_id: caller.correlationId,
  });
  await writeOutbox(
    tx,
    createEvent({
      tenant_id: tenantId,
      event_type: TRANSLATIONS_CHANGED_EVENT,
      schema_version: 1,
      aggregate_type: 'translation_set',
      aggregate_id: tenantId,
      aggregate_version: entry.version,
      correlation_id: caller.correlationId,
      actor: { type: 'user', id: caller.actorId },
      payload: { locale: entry.locale, key: entry.key, overridden },
    }),
  );
}

function refused(status: 404 | 412 | 422, code: string, detail?: string): Outcome {
  return { kind: 'refused', status, code, ...(detail ? { detail } : {}) };
}
