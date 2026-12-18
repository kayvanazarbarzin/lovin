'use server';
// BFF actions of the task page (T-569): each checks the shape and forwards with the session's
// token; the API decides permission, scope and versions. A done action refreshes the page.
import { revalidatePath } from 'next/cache';
import type { FormState } from '../../../../features/tasks/task-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const INVALID: FormState = { status: 'error', problem: { status: 400, code: 'VALIDATION_FAILED' } };
const JSON_HEADERS = { 'content-type': 'application/json' };

const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};
const ids = (...values: unknown[]) =>
  values.every((value) => typeof value === 'string' && UUID.test(value));

function settled(taskId: string, outcome: Outcome<unknown>): FormState {
  if (!outcome.ok) return { status: 'error', problem: outcome };
  revalidatePath(`/tasks/${taskId}`);
  return { status: 'done' };
}

export async function addChecklistItem(taskId: string, _state: FormState, form: FormData) {
  const title = text(form, 'title');
  if (!ids(taskId) || !title) return INVALID;
  return settled(taskId, await callApi(`/tasks/${taskId}/checklist`, post({ title })));
}

export async function setChecklistDone(item: {
  taskId: string;
  itemId: string;
  done: boolean;
  version: number;
}) {
  if (!ids(item.taskId, item.itemId) || typeof item.done !== 'boolean') return INVALID;
  if (!Number.isInteger(item.version)) return INVALID;
  const outcome = await callApi(`/tasks/${item.taskId}/checklist/${item.itemId}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ done: item.done, expected_version: item.version }),
  });
  return settled(item.taskId, outcome);
}

export async function removeChecklistItem(item: { taskId: string; itemId: string }) {
  if (!ids(item.taskId, item.itemId)) return INVALID;
  const path = `/tasks/${item.taskId}/checklist/${item.itemId}`;
  return settled(item.taskId, await callApi(path, { method: 'DELETE' }));
}

export async function addSubtask(taskId: string, _state: FormState, form: FormData) {
  const title = text(form, 'title');
  if (!ids(taskId) || !title) return INVALID;
  return settled(taskId, await callApi(`/tasks/${taskId}/subtasks`, post({ title })));
}

export async function addDependency(taskId: string, _state: FormState, form: FormData) {
  const dependsOn = text(form, 'depends_on_id');
  if (!ids(taskId, dependsOn)) return INVALID;
  const outcome = await callApi(
    `/tasks/${taskId}/dependencies`,
    post({ depends_on_id: dependsOn }),
  );
  return settled(taskId, outcome);
}

export async function removeDependency(link: { taskId: string; dependsOnId: string }) {
  if (!ids(link.taskId, link.dependsOnId)) return INVALID;
  const path = `/tasks/${link.taskId}/dependencies/${link.dependsOnId}`;
  return settled(link.taskId, await callApi(path, { method: 'DELETE' }));
}

export async function addComment(taskId: string, _state: FormState, form: FormData) {
  const body = text(form, 'body');
  const mentions = form.getAll('mentions').filter((value) => typeof value === 'string');
  if (!ids(taskId, ...mentions) || !body) return INVALID;
  return settled(taskId, await callApi(`/tasks/${taskId}/comments`, post({ body, mentions })));
}

/** A short-lived download link of a scanned attachment (the API checks scope and scan state). */
export async function attachmentLink(link: { taskId: string; attachmentId: string }) {
  if (!ids(link.taskId, link.attachmentId))
    return { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
  return callApi<{ url: string }>(`/tasks/${link.taskId}/attachments/${link.attachmentId}/url`);
}
