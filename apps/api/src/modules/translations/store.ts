// Tenant overrides of UI text (T-344): rows of conf.translation_override and the per-tenant cache
// that GET /translations/{locale} serves on every page load. This process clears the cache after
// each change it commits; `i18n.translations.changed.v1` (consumer api-translations-cache) clears
// it where another process made the change. The TTL bounds staleness for API instances that did
// not receive the event (a durable consumer hands each event to one instance).
import type { EventHandler, Queryable } from '@lavin/events';
import { isMessageKey, LOCALES, type Locale, type Overrides } from '@lavin/i18n';

export const TRANSLATIONS_CHANGED_EVENT = 'i18n.translations.changed.v1';
const TTL_MS = 30_000;

export interface OverrideRow {
  locale: Locale;
  key: string;
  /** null = back to the bundle text; the row keeps the version for If-Match. */
  text: string | null;
  version: number;
}

export async function overrideRows(db: Queryable, tenantId: string): Promise<OverrideRow[]> {
  const { rows } = await db.query<Omit<OverrideRow, 'version'> & { version: string }>(
    `SELECT locale, key, text, version FROM conf.translation_override WHERE tenant_id = $1`,
    [tenantId],
  );
  return rows.map((row) => ({ ...row, version: Number(row.version) }));
}

async function loadOverrides(db: Queryable, tenantId: string, locale: Locale): Promise<Overrides> {
  const { rows } = await db.query<{ key: string; text: string }>(
    `SELECT key, text FROM conf.translation_override
      WHERE tenant_id = $1 AND locale = $2 AND text IS NOT NULL`,
    [tenantId, locale],
  );
  // A key removed from the bundles in a later release is ignored, not shown.
  return Object.fromEntries(
    rows.filter((row) => isMessageKey(row.key)).map((row) => [row.key, row.text]),
  );
}

export interface TranslationCache {
  overrides(tenantId: string, locale: Locale): Promise<Overrides>;
  clear(tenantId: string): void;
}

export function createTranslationCache(db: Queryable, ttlMs = TTL_MS): TranslationCache {
  const entries = new Map<string, { loadedAt: number; value: Promise<Overrides> }>();
  return {
    overrides(tenantId, locale) {
      const id = `${tenantId}:${locale}`;
      const cached = entries.get(id);
      if (cached && Date.now() - cached.loadedAt < ttlMs) return cached.value;
      const value = loadOverrides(db, tenantId, locale);
      entries.set(id, { loadedAt: Date.now(), value });
      value.catch(() => entries.delete(id));
      return value;
    },
    clear(tenantId) {
      for (const locale of LOCALES) entries.delete(`${tenantId}:${locale}`);
    },
  };
}

/** Consumer handler for `i18n.translations.changed.v1`. */
export function onTranslationsChanged(cache: Pick<TranslationCache, 'clear'>): EventHandler {
  return async (event) => cache.clear(event.tenant_id);
}
