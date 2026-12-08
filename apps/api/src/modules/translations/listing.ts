// GET /admin/translations: every bundle key with both languages' default text and the tenant's
// override, filtered by key or text (Persian letters folded like the stored overrides).
import type { Queryable } from '@lavin/events';
import { defaultText, messageKeys, type Locale, type MessageKey } from '@lavin/i18n';
import { normalizeText } from './service.ts';
import { overrideRows, type OverrideRow } from './store.ts';

export const LIST_LIMIT = 100;

interface Text {
  default: string;
  override: string | null;
  version: number;
}
interface Item {
  key: MessageKey;
  fa: Text;
  en: Text;
}

const fold = (text: string) => normalizeText(text).toLowerCase();

function matches(item: Item, needle: string, locale?: Locale) {
  if (fold(item.key).includes(needle)) return true;
  const texts = locale ? [item[locale]] : [item.fa, item.en];
  return texts.some(
    (text) => fold(text.default).includes(needle) || fold(text.override ?? '').includes(needle),
  );
}

export async function listTranslations(
  db: Queryable,
  tenantId: string,
  query: { locale?: Locale | undefined; q?: string | undefined },
) {
  const stored = new Map<string, OverrideRow>(
    (await overrideRows(db, tenantId)).map((row) => [`${row.locale}:${row.key}`, row]),
  );
  const textOf = (key: MessageKey, locale: Locale): Text => {
    const row = stored.get(`${locale}:${key}`);
    return {
      default: defaultText(key, locale),
      override: row?.text ?? null,
      version: row?.version ?? 0,
    };
  };
  const needle = query.q ? fold(query.q) : '';
  const items = messageKeys
    .map((key) => ({ key, fa: textOf(key, 'fa'), en: textOf(key, 'en') }))
    .filter((item) => !needle || matches(item, needle, query.locale));
  return { total: items.length, items: items.slice(0, LIST_LIMIT) };
}
