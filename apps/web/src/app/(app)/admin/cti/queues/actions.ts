'use server';
// BFF actions of the call-center admin page (T-582): queue skill and agent skills. The page checks
// the shapes first (`queue-admin-model.ts`); the API decides permissions and checks them again.
import type { MessageKey } from '@lavin/i18n';
import { revalidatePath } from 'next/cache';
import {
  checkSkills,
  queueBody,
  type SkillRow,
} from '../../../../../features/cti/queue-admin-model.ts';
import { callApi, UUID } from '../../../../../lib/api-call.ts';
import { problemKey } from '../../../../../lib/problems.ts';

export type QueueOutcome = { ok: true } | { ok: false; problem: MessageKey };

const PROBLEMS = { FEATURE_DISABLED: 'cti.queues.off' } as const;

const put = (body: unknown): RequestInit => ({
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export async function saveQueue(form: FormData): Promise<QueueOutcome> {
  const checked = queueBody(form);
  if (!checked.ok) return checked;
  const outcome = await callApi('/cti/queues', put(checked.value));
  if (!outcome.ok) return { ok: false, problem: problemKey(PROBLEMS, outcome) };
  revalidatePath('/admin/cti/queues');
  return { ok: true };
}

/** An agent's skills; null when the API refuses (the editor then shows a generic error). */
export async function loadSkills(userId: string): Promise<SkillRow[] | null> {
  if (!UUID.test(userId)) return null;
  const outcome = await callApi<{ skills: SkillRow[] }>(`/cti/agents/${userId}/skills`);
  return outcome.ok ? outcome.value.skills : null;
}

export async function saveSkills(userId: string, rows: SkillRow[]): Promise<QueueOutcome> {
  if (!UUID.test(userId) || !Array.isArray(rows)) return { ok: false, problem: 'common.error' };
  // Action arguments come from the browser: coerce before checking.
  const typed = rows.map((row: Partial<SkillRow> | null) => ({
    skill: String(row?.skill ?? ''),
    level: Number(row?.level),
  }));
  const checked = checkSkills(typed);
  if (!checked.ok) return checked;
  const outcome = await callApi(`/cti/agents/${userId}/skills`, put(checked.value));
  if (!outcome.ok) return { ok: false, problem: problemKey(PROBLEMS, outcome) };
  revalidatePath('/admin/cti/queues');
  return { ok: true };
}
