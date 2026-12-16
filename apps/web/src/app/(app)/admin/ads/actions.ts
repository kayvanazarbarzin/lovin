'use server';
// BFF actions of the ad platform connectors page (T-508): the API decides permission and
// validation; secrets are forwarded once and never come back.
import { revalidatePath } from 'next/cache';
import {
  connectorBody,
  type AdConnectorTest,
  type ConnectorForm,
} from '../../../../features/marketing/ad-connector-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

export async function saveConnector(id: string, form: ConnectorForm): Promise<Outcome<unknown>> {
  const body = UUID.test(id) ? connectorBody(form) : null;
  if (!body) return invalid;
  const outcome = await callApi<unknown>(`/marketing/ad-connectors/${id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (outcome.ok) revalidatePath('/admin/ads');
  return outcome;
}

export async function testConnector(id: string): Promise<Outcome<AdConnectorTest>> {
  if (!UUID.test(id)) return invalid;
  return callApi<AdConnectorTest>(`/marketing/ad-connectors/${id}/test`, post());
}
