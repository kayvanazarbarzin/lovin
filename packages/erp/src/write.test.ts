import { erpHttpSchema } from '@lavin/settings';
import { startSmsPanel, type SmsPanelStandIn } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ErpCall } from './session.ts';
import { createErpCustomer, createErpProforma, openErpSession } from './write.ts';

let erp: SmsPanelStandIn;
beforeAll(async () => {
  erp = await startSmsPanel();
});
afterAll(() => erp.close());

function connector() {
  return erpHttpSchema.parse({
    auth: { mode: 'header', header: { name: 'Authorization', value: 'Bearer {api_key}' } },
    product: {
      request: { method: 'GET', url: `${erp.url}/products` },
      items: '',
      fields: { id: 'Id', name: 'Name' },
    },
    write: {
      customer: {
        request: {
          method: 'POST',
          url: `${erp.url}/persons`,
          body: { format: 'json', fields: { Name: '{name}', Mobile: '{phone}' } },
        },
        id: 'Result.Id',
      },
      proforma: {
        request: {
          method: 'POST',
          url: `${erp.url}/proformas`,
          body: {
            format: 'json',
            fields: { Customer: '{customer_id}', Ref: '{reference}', Items: '{lines}' },
          },
        },
        id: 'Result.Id',
        number: 'Result.Number',
        line: {
          format: 'json',
          fields: { Product: '{product_id}', Qty: '{quantity:number}', Off: '{discount_percent}' },
        },
      },
    },
    secrets: { api_key: 'test-key' },
  });
}

const proformaValues = {
  customer_id: 'c-7',
  reference: 'r-1',
  title: 'سفارش',
  currency: 'IRR',
  net_total: '100',
  vat: '9',
  gross_total: '109',
  date: '2026-12-16',
};

describe('ERP writes', () => {
  it('creates a customer, then a proforma with one line per deal line', async () => {
    erp.on('POST /persons', { json: { Result: { Id: 'c-7' } } });
    erp.on('POST /proformas', { json: { Result: { Id: 'pf-1', Number: '1403-0012' } } });
    erp.requests.length = 0;
    const calls: ErpCall[] = [];
    const options = {
      internalHosts: [erp.host],
      onCall: async (call: ErpCall) => void calls.push(call),
    };
    const definition = connector();
    const session = await openErpSession(definition, options);
    const customer = await createErpCustomer(
      {
        definition,
        session,
        values: { name: 'علی رضایی', phone: '09121234567', email: '', reference: 'r-1' },
      },
      options,
    );
    expect(customer).toEqual({ id: 'c-7', number: null });
    const lines = [
      { product_id: 'p-1', quantity: '2', discount_percent: '10' },
      { product_id: 'p-2', quantity: '1.5', discount_percent: '0' },
    ];
    const proforma = await createErpProforma(
      { definition, session, values: proformaValues, lines },
      options,
    );
    expect(proforma).toEqual({ id: 'pf-1', number: '1403-0012' });
    expect(erp.requests.map((request) => request.headers.authorization)).toEqual([
      'Bearer test-key',
      'Bearer test-key',
    ]);
    expect(JSON.parse(erp.requests[1]?.body ?? '{}')).toEqual({
      Customer: 'c-7',
      Ref: 'r-1',
      Items: [
        { Product: 'p-1', Qty: 2, Off: '10' },
        { Product: 'p-2', Qty: 1.5, Off: '0' },
      ],
    });
    expect(calls.map((call) => `${call.step}:${String(call.ok)}`)).toEqual([
      'write_customer:true',
      'write_proforma:true',
    ]);
  });

  it('reports a refused or id-less write with a short code and no URL', async () => {
    const calls: ErpCall[] = [];
    const options = {
      internalHosts: [erp.host],
      onCall: async (call: ErpCall) => void calls.push(call),
    };
    const definition = connector();
    const session = await openErpSession(definition, options);
    const input = { definition, session, values: proformaValues, lines: [] };
    erp.on('POST /proformas', { status: 500 });
    await expect(createErpProforma(input, options)).rejects.toThrow('write_proforma failed: 500');
    erp.on('POST /proformas', { json: { Result: {} } });
    await expect(createErpProforma(input, options)).rejects.toThrow('write_proforma failed: no id');
    expect(calls.map((call) => call.detail)).toEqual([
      'write_proforma failed: 500',
      'write_proforma failed: no id',
    ]);
  });

  it('refuses when the definition has no writes', async () => {
    const definition = erpHttpSchema.parse({
      auth: { mode: 'none' },
      customer: {
        request: { method: 'GET', url: `${erp.url}/customers` },
        items: '',
        fields: { id: 'Id', name: 'Name' },
      },
      secrets: {},
    });
    const options = { internalHosts: [erp.host], onCall: async () => undefined };
    expect(() => openErpSession(definition, options)).toThrow('write_proforma failed: not defined');
  });
});
