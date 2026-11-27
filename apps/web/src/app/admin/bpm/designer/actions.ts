'use server';

import { apiFetch, currentSession } from '../../../../lib/session.ts';

const DEFINITIONS = '/workflows/definitions';

export async function saveWorkflowDraft(input: { key: string; xml: string }) {
  const session = await currentSession();
  if (!session) return null;
  const response = await apiFetch(session, DEFINITIONS, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: input.key, kind: 'bpmn', xml: input.xml }),
  });
  if (!response.ok) return null;
  const { id } = (await response.json()) as { id: string };
  return id;
}
