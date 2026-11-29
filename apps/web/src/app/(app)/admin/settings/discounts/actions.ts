'use server';

import { toDmnXml } from '@lavin/bpmn';
import { revalidatePath } from 'next/cache';
import {
  discountKey,
  policyTable,
  type Band,
} from '../../../../../features/bpm/discount-policy.ts';
import { apiFetch, currentSession } from '../../../../../lib/session.ts';
import { saveWorkflowDraft, submitWorkflowDraft } from '../../bpm/designer/actions.ts';

const page = '/admin/settings/discounts';
export async function saveDiscount(bands: Band[], sample: number, submit: boolean) {
  const table = policyTable(bands);
  if (!table || !Number.isFinite(sample) || sample < 0 || sample > 100) return 'invalid';
  const id = await saveWorkflowDraft({ key: discountKey, kind: 'dmn', xml: await toDmnXml(table) });
  if (!id) return 'failed';
  const result = submit
    ? await submitWorkflowDraft({ id, variables: { discountPercent: sample } })
    : 'saved';
  revalidatePath(page);
  return result;
}

export async function approveDiscount(id: string) {
  const session = await currentSession();
  if (!session || !/^[a-f0-9-]{36}$/i.test(id)) return false;
  const path = '/workflows/definitions/' + id;
  const source = await apiFetch(session, path);
  if (!source.ok || (await source.json()).key !== discountKey) return false;
  const response = await apiFetch(session, path + '/approve', { method: 'POST' });
  revalidatePath(page);
  return response.ok;
}
