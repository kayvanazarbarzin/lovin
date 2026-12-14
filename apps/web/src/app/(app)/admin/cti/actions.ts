'use server';
// BFF actions of the PBX admin panel (T-219); the API decides every permission and validation.
import { revalidatePath } from 'next/cache';
import {
  connectionBody,
  parseExtensions,
  type CtiOutcome,
} from '../../../../features/cti/connection-model.ts';
import { apiFetch, currentSession } from '../../../../lib/session.ts';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JSON_BODY = { 'content-type': 'application/json' };

type Body = Record<string, unknown>;

async function call(path: string, init: RequestInit): Promise<{ ok: boolean; body: Body } | null> {
  const session = await currentSession();
  if (!session) return null;
  const response = await apiFetch(session, `/cti/connections${path}`, init);
  const body = (await response.json().catch(() => ({}))) as Body;
  return { ok: response.ok, body };
}

function problem(result: { body: Body } | null): CtiOutcome {
  if (!result) return { ok: false, code: 'AUTHZ_DENIED' };
  const detail = typeof result.body['detail'] === 'string' ? result.body['detail'] : undefined;
  return { ok: false, code: String(result.body['code'] ?? 'ERROR'), ...(detail ? { detail } : {}) };
}

/** JSON only with a body: Fastify refuses an empty body declared as JSON. */
const send = (method: string, body?: unknown): RequestInit =>
  body === undefined ? { method } : { method, headers: JSON_BODY, body: JSON.stringify(body) };

/** Create (no id) or a new pending version of `id`. */
export async function saveConnection(id: string | null, form: FormData): Promise<CtiOutcome> {
  if (id !== null && !ID.test(id)) return { ok: false, code: 'VALIDATION_FAILED' };
  const body = connectionBody(form);
  const result = await call(id ? `/${id}` : '', send(id ? 'PUT' : 'POST', body));
  if (!result?.ok) return problem(result);
  revalidatePath('/admin/cti');
  return {
    ok: true,
    message: 'cti.done.saved',
    values: { version: Number(result.body['pending_version'] ?? 1) },
  };
}

export async function testConnection(id: string): Promise<CtiOutcome> {
  if (!ID.test(id)) return { ok: false, code: 'VALIDATION_FAILED' };
  const result = await call(`/${id}/test`, send('POST'));
  if (!result?.ok) return problem(result);
  revalidatePath('/admin/cti');
  const version = Number(result.body['version']);
  if (result.body['ok'] === true)
    return {
      ok: true,
      message: 'cti.done.testPassed',
      values: { version, latency: Number(result.body['latency_ms']) },
    };
  const checks = (result.body['checks'] ?? []) as { name: string; ok: boolean; detail?: string }[];
  const failed = checks.find((check) => !check.ok);
  // A failed plugin test keeps the version pending (T-552), so it can run again.
  const code = result.body['state'] === 'pending' ? 'TEST_PENDING' : 'TEST_FAILED';
  const check = failed ? { check: failed.name } : {};
  return { ok: false, code, detail: failed?.detail ?? '', ...check, values: { version } };
}

export async function switchConnection(id: string, enable: boolean): Promise<CtiOutcome> {
  if (!ID.test(id)) return { ok: false, code: 'VALIDATION_FAILED' };
  const result = await call(`/${id}/${enable ? 'enable' : 'disable'}`, send('POST'));
  if (!result?.ok) return problem(result);
  revalidatePath('/admin/cti');
  return { ok: true, message: enable ? 'cti.done.enabled' : 'cti.done.disabled' };
}

export async function loadExtensions(id: string): Promise<string | null> {
  if (!ID.test(id)) return null;
  const result = await call(`/${id}/extensions`, { method: 'GET' });
  if (!result?.ok) return null;
  const items = (result.body['extensions'] ?? []) as { extension: string; user_id: string }[];
  return items.map((item) => `${item.extension} ${item.user_id}`).join('\n');
}

export async function saveExtensions(id: string, input: string): Promise<CtiOutcome> {
  if (!ID.test(id)) return { ok: false, code: 'VALIDATION_FAILED' };
  const { extensions, bad } = parseExtensions(input);
  if (bad.length > 0) return { ok: false, code: 'VALIDATION_FAILED' };
  const result = await call(`/${id}/extensions`, send('PUT', { extensions }));
  if (!result?.ok) return problem(result);
  return { ok: true, message: 'cti.done.extensions' };
}
