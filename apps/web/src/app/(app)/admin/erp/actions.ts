'use server';
// BFF actions of the ERP connector page (T-509): the API decides permission and validation;
// secrets are forwarded once and never come back.
import { revalidatePath } from 'next/cache';
import {
  erpBody,
  type ErpConnectorTest,
  type ErpForm,
} from '../../../../features/sales/erp-connector-model.ts';
import { callApi, post, type Outcome } from '../../../../lib/api-call.ts';

export async function saveErpConnector(form: ErpForm): Promise<Outcome<unknown>> {
  const body = erpBody(form);
  if (!body) return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  const outcome = await callApi<unknown>('/sales/erp-connector', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (outcome.ok) revalidatePath('/admin/erp');
  return outcome;
}

export async function testErpConnector(): Promise<Outcome<ErpConnectorTest>> {
  return callApi<ErpConnectorTest>('/sales/erp-connector/test', post());
}
