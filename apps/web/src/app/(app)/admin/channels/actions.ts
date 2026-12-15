'use server';
// BFF actions of the channel accounts page (T-341, T-202 API). The API decides every permission
// and validation; credentials are forwarded once and never come back.
import { revalidatePath } from 'next/cache';
import {
  createBody,
  testBody,
  updateBody,
  type AccountOutcome,
  type Provider,
  type TestCheck,
} from '../../../../features/channels/account-model.ts';
import { callApi, post, UUID } from '../../../../lib/api-call.ts';

const invalid = { ok: false, code: 'VALIDATION_FAILED' } as const;
const PROVIDERS = new Set([
  'bale',
  'rubika',
  'telegram',
  'email',
  'webchat',
  'plugin',
  'kavenegar',
  'sms_http',
]);
type Saved = { version: number; pending_version: number | null };

/** Create (no id) or a new pending version of `id`; it becomes active only after a passing test. */
export async function saveAccount(
  id: string | null,
  provider: Provider,
  form: FormData,
): Promise<AccountOutcome> {
  if ((id !== null && !UUID.test(id)) || !PROVIDERS.has(provider)) return invalid;
  const body = id ? updateBody(form, provider) : createBody(form);
  if (!body) return invalid;
  const path = `/channels/accounts${id ? `/${id}` : ''}`;
  const init = id
    ? { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    : post(body);
  const outcome = await callApi<Saved>(path, init);
  if (!outcome.ok) return outcome;
  revalidatePath('/admin/channels');
  const version = outcome.value.pending_version ?? outcome.value.version;
  return { ok: true, message: 'channels.admin.done.saved', values: { version } };
}

type TestResult = {
  ok: boolean;
  latency_ms: number;
  version: number;
  /** `pending` when a plugin test fails: the version stays testable. */
  state: 'active' | 'failed' | 'pending';
  checks: TestCheck[];
};

export async function testAccount(id: string, form: FormData): Promise<AccountOutcome> {
  if (!UUID.test(id)) return invalid;
  const outcome = await callApi<TestResult>(`/channels/accounts/${id}/test`, post(testBody(form)));
  if (!outcome.ok) return outcome;
  revalidatePath('/admin/channels');
  const { ok, latency_ms: latency, version, state, checks } = outcome.value;
  if (ok)
    return { ok, message: 'channels.admin.done.testPassed', values: { version, latency }, checks };
  const code = state === 'pending' ? 'TEST_PENDING' : 'TEST_FAILED';
  return { ok, code, values: { version }, checks };
}

export async function rollbackAccount(id: string, version: number): Promise<AccountOutcome> {
  if (!UUID.test(id) || !Number.isSafeInteger(version) || version < 1) return invalid;
  const outcome = await callApi(`/channels/accounts/${id}/rollback`, post({ version }));
  if (!outcome.ok) return outcome;
  revalidatePath('/admin/channels');
  return { ok: true, message: 'channels.admin.done.rolledBack', values: { version } };
}
