'use server';
// The header language switcher (T-342): stores the caller's own choice; the API checks the value.
import { isLocale, type Locale } from '@lavin/i18n';
import { revalidatePath } from 'next/cache';
import { callApi, type Outcome } from '../../../lib/api-call.ts';

export async function chooseLocale(locale: Locale): Promise<Outcome<{ locale: Locale }>> {
  if (!isLocale(locale)) return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  const outcome = await callApi<{ locale: Locale }>('/me/locale', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ locale }),
  });
  if (outcome.ok) revalidatePath('/', 'layout');
  return outcome;
}
