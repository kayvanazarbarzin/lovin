'use server';
// Lead form submission (T-321): the page's Idempotency-Key goes along, so a double click or a
// retry makes one lead. Empty inputs are left out; the API checks required fields again.
import { FIELD_NAMES, type SubmitState } from '../../../features/marketing/lead-form-model.ts';
import { publicApi } from '../../../lib/public-api.ts';

const CODE = /^[0-9A-Za-z]{10}$/u;
const KEY = /^[0-9a-f-]{36}$/u;

/** The page's UTM (JSON in a hidden input); anything unreadable is no UTM. */
function utmOf(value: FormDataEntryValue | null): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(typeof value === 'string' ? value : '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function bodyOf(form: FormData) {
  const values: Record<string, string> = {};
  for (const name of FIELD_NAMES) {
    const value = form.get(name);
    if (typeof value === 'string' && value.trim()) values[name] = value.trim();
  }
  return { values, consent: form.get('consent') === 'on', utm: utmOf(form.get('utm')) };
}

export async function submitLeadForm(_state: SubmitState, form: FormData): Promise<SubmitState> {
  const code = String(form.get('code') ?? '');
  const key = String(form.get('key') ?? '');
  if (!CODE.test(code)) return { status: 'error', code: 'NOT_FOUND' };
  const response = await publicApi(`/marketing/forms/${code}/submissions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(KEY.test(key) ? { 'idempotency-key': key } : {}),
    },
    body: JSON.stringify(bodyOf(form)),
  }).catch(() => null);
  if (response?.ok) return { status: 'sent' };
  const problem = (await response?.json().catch(() => ({}))) as { code?: unknown } | undefined;
  return { status: 'error', code: typeof problem?.code === 'string' ? problem.code : 'ERROR' };
}
