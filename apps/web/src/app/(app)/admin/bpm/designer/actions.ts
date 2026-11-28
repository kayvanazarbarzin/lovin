'use server';

import type { SampleVariables } from '@lavin/bpmn';
import { apiFetch, currentSession } from '../../../../../lib/session.ts';

const DEFINITIONS = '/workflows/definitions';

export async function saveWorkflowDraft(input: { key: string; xml: string; kind: 'bpmn' | 'dmn' }) {
  if (input.kind !== 'bpmn' && input.kind !== 'dmn') return null;
  const session = await currentSession();
  if (!session) return null;
  const response = await apiFetch(session, DEFINITIONS, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: input.key, kind: input.kind, xml: input.xml }),
  });
  if (!response.ok) return null;
  const { id } = (await response.json()) as { id: string };
  return id;
}

export async function submitWorkflowDraft(input: { id: string; variables: SampleVariables }) {
  if (!/^[a-f0-9-]{36}$/i.test(input.id)) return 'request_failed';
  const session = await currentSession();
  if (!session) return 'request_failed';
  const version = `${DEFINITIONS}/${encodeURIComponent(input.id)}`;
  const validation = await apiFetch(session, version + '/validate', { method: 'POST' });
  // Conflict may mean the same request already moved to pending approval.
  if (validation.status !== 409) {
    if (!validation.ok) return 'validation_failed';
    const simulation = await apiFetch(session, version + '/simulate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ variables: input.variables }),
    });
    if (!simulation.ok) return 'simulation_failed';
  }
  const submission = await apiFetch(session, version + '/deploy', {
    method: 'POST',
    headers: { 'idempotency-key': input.id },
  });
  return submission.status === 202 ? 'requested' : 'request_failed';
}
