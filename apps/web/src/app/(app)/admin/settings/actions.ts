'use server';
// BFF actions for the admin settings pages; the API decides every permission and validation.
import { revalidatePath } from 'next/cache';
import type { ActionOutcome } from '../../../../features/settings/outcome.ts';
import { apiFetch, currentSession } from '../../../../lib/session.ts';

const KEY = /^[a-z_]+(\.[a-z0-9_]+)+$/;
const JSON_BODY = { 'content-type': 'application/json' };

async function call(key: string, path: string, init: RequestInit): Promise<ActionOutcome> {
  if (!KEY.test(key)) return { ok: false, code: 'SETTING_UNKNOWN' };
  const session = await currentSession();
  if (!session) return { ok: false, code: 'AUTHZ_DENIED' };
  const response = await apiFetch(session, `/admin/settings/${key}${path}`, init);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const detail = typeof body['detail'] === 'string' ? body['detail'] : undefined;
    return { ok: false, code: String(body['code'] ?? 'ERROR'), ...(detail ? { detail } : {}) };
  }
  if (path === '/test') {
    if (body['ok'] === true) return { ok: true, kind: 'test_passed' };
    return { ok: false, code: 'SETTING_TEST_FAILED', detail: String(body['reason'] ?? '') };
  }
  revalidatePath(`/admin/settings/${key}`);
  return { ok: true, kind: body['status'] === 'pending_approval' ? 'pending_approval' : 'active' };
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: JSON_BODY,
  body: JSON.stringify(body),
});

export async function testSetting(key: string, value: unknown): Promise<ActionOutcome> {
  return call(key, '/test', post({ value }));
}

/** `version` is the active version the editor showed (If-Match). */
export async function saveSetting(
  key: string,
  value: unknown,
  version: number,
): Promise<ActionOutcome> {
  if (!Number.isInteger(version) || version < 0) return { ok: false, code: 'VERSION_CONFLICT' };
  return call(key, '', {
    method: 'PUT',
    headers: { ...JSON_BODY, 'if-match': `"${version}"` },
    body: JSON.stringify({ value }),
  });
}

export async function approveVersion(key: string, version: number): Promise<ActionOutcome> {
  return call(key, '/approve', post({ version }));
}

export async function rollbackTo(key: string, version: number): Promise<ActionOutcome> {
  return call(key, '/rollback', post({ to_version: version }));
}
