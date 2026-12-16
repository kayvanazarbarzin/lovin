import { describe, expect, it } from 'vitest';
import { erpHttpSchema, erpOrigin, parseErpHttpDefinition } from './erp-http.ts';

const base = 'https://erp.example.com';
const login = {
  mode: 'login',
  request: {
    method: 'POST',
    url: `${base}/login`,
    body: { format: 'json', fields: { user: '{username}', pass: '{password}' } },
  },
  session: { from: 'cookie' },
  header: { name: 'Cookie', value: '{session}' },
};
const customers = {
  request: { method: 'GET', url: `${base}/customers?page={page}&size={page_size}` },
  items: 'data',
  paging: { size: 50 },
  fields: { id: 'Id', name: 'Name' },
};
const valid = { auth: login, customer: customers, secrets: { username: 'u', password: 'p' } };

describe('erpHttpSchema', () => {
  it('accepts a login connector and fills the defaults', () => {
    const parsed = erpHttpSchema.parse(valid);
    expect(parsed.customer?.answer).toBe('json');
    expect(erpOrigin(parsed)).toBe(base);
  });

  it('accepts a SOAP request with an XML body and XML answer', () => {
    const soap = {
      method: 'POST',
      url: `${base}/Service.svc`,
      headers: { SOAPAction: 'GetInvoices' },
      body: { format: 'xml', text: '<Envelope><Key>{api_key}</Key></Envelope>' },
    };
    const definition = {
      auth: { mode: 'none' },
      invoice: {
        request: soap,
        answer: 'xml',
        items: 'Envelope.Body.Invoices.Invoice',
        fields: { id: 'Id', status: 'State' },
      },
      secrets: { api_key: 'k' },
    };
    expect(erpHttpSchema.safeParse(definition).success).toBe(true);
  });

  it('refuses unknown placeholders, missing secrets, a second origin and no entity', () => {
    const issues = (input: object) =>
      erpHttpSchema.safeParse(input).error?.issues.map((issue) => issue.message) ?? [];
    const strange = { ...customers, request: { method: 'GET', url: `${base}/c?x={tenant}` } };
    expect(issues({ ...valid, customer: strange })).toContain('unknown placeholder {tenant}');
    expect(issues({ ...valid, secrets: { username: 'u' } })).toContain('secret missing');
    expect(issues({ ...valid, auth: { mode: 'basic' }, secrets: {} })).toContain('secret missing');
    const other = { ...customers, request: { method: 'GET', url: 'https://evil.example/c' } };
    expect(issues({ ...valid, customer: other })).toContain('requests use more than one origin');
    expect(issues({ auth: { mode: 'none' }, secrets: {} })).toContain('no entity defined');
    // `{session}` only exists after a login.
    const header = { mode: 'header', header: { name: 'Authorization', value: 'Bearer {session}' } };
    expect(issues({ ...valid, auth: header })).toContain('unknown placeholder {session}');
  });

  it('accepts writes on the same origin with {lines} and a line template (T-553)', () => {
    const write = {
      customer: {
        request: {
          method: 'POST',
          url: `${base}/persons`,
          body: { format: 'json', fields: { Name: '{name}', Mobile: '{phone}' } },
        },
        id: 'Result.Id',
      },
      proforma: {
        request: {
          method: 'POST',
          url: `${base}/proformas`,
          body: { format: 'json', fields: { Customer: '{customer_id}', Items: '{lines}' } },
        },
        id: 'Result.Id',
        number: 'Result.Number',
        line: { format: 'json', fields: { Product: '{product_id}', Qty: '{quantity:number}' } },
      },
    };
    expect(erpHttpSchema.safeParse({ ...valid, write }).success).toBe(true);
    const issues = (input: object) =>
      erpHttpSchema.safeParse(input).error?.issues.map((issue) => issue.message) ?? [];
    const proforma = write.proforma;
    const noLines = {
      ...proforma,
      request: { ...proforma.request, body: { format: 'json', fields: {} } },
    };
    expect(issues({ ...valid, write: { proforma: noLines } })).toContain('no {lines}');
    const badLine = { ...proforma, line: { format: 'json', fields: { Who: '{customer_id}' } } };
    expect(issues({ ...valid, write: { proforma: badLine } })).toContain(
      'unknown placeholder {customer_id}',
    );
    const elsewhere = {
      ...proforma,
      request: { ...proforma.request, url: 'https://evil.example/p' },
    };
    expect(issues({ ...valid, write: { proforma: elsewhere } })).toContain(
      'requests use more than one origin',
    );
  });

  it('parses stored text, null when broken', () => {
    expect(parseErpHttpDefinition(JSON.stringify(valid))?.customer?.paging?.size).toBe(50);
    expect(parseErpHttpDefinition('{')).toBeNull();
  });
});
