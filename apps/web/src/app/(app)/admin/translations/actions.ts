'use server';
// BFF actions of the translations page (T-344). The API checks the grant, placeholders, length and
// version; a success revalidates every page so the new text shows on the next render.
import { isLocale, isMessageKey, type Locale } from '@lavin/i18n';
import { revalidatePath } from 'next/cache';
import type { TranslationOutcome } from '../../../../features/translations/model.ts';
import { callApi } from '../../../../lib/api-call.ts';

type Target = { locale: Locale; key: string; version: number };
const invalid = { ok: false, code: 'VALIDATION_FAILED' } as const;

async function change(target: Target, text: string | null): Promise<TranslationOutcome> {
  if (!isLocale(target.locale) || !isMessageKey(target.key)) return invalid;
  if (!Number.isInteger(target.version) || target.version < 0) return invalid;
  const ifMatch = { 'if-match': `"${target.version}"` };
  const init: RequestInit =
    text === null
      ? { method: 'DELETE', headers: ifMatch }
      : {
          method: 'PUT',
          headers: { ...ifMatch, 'content-type': 'application/json' },
          body: JSON.stringify({ text }),
        };
  const outcome = await callApi(`/admin/translations/${target.locale}/${target.key}`, init);
  if (!outcome.ok) return { ok: false, code: outcome.code };
  revalidatePath('/', 'layout');
  return { ok: true, kind: text === null ? 'reverted' : 'saved' };
}

export async function saveTranslation(target: Target, text: string): Promise<TranslationOutcome> {
  if (typeof text !== 'string' || !text.trim()) return invalid;
  return change(target, text);
}

export async function revertTranslation(target: Target): Promise<TranslationOutcome> {
  return change(target, null);
}
