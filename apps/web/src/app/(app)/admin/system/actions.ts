'use server';
// BFF action of the system page (T-351): a secret is sent once to the API and never read back.
import { revalidatePath } from 'next/cache';
import { apiFetch, currentSession } from '../../../../lib/session.ts';

const NAME = /^[a-z_]+(\.[a-z0-9_]+)+$/;

export type RotateOutcome = { ok: true } | { ok: false; code: string };

export async function rotateSecret(name: string, value: string): Promise<RotateOutcome> {
  if (!NAME.test(name)) return { ok: false, code: 'SETTING_UNKNOWN' };
  if (!value) return { ok: false, code: 'VALIDATION_FAILED' };
  const session = await currentSession();
  if (!session) return { ok: false, code: 'AUTHZ_DENIED' };
  const response = await apiFetch(session, `/admin/secrets/${name}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ value }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { code?: unknown };
    return { ok: false, code: String(body.code ?? 'ERROR') };
  }
  revalidatePath('/admin/system');
  return { ok: true };
}
