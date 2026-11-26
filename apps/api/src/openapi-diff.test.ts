import { describe, expect, it } from 'vitest';
import { diffOpenApi, type Paths } from './openapi-diff.ts';

const contract: Paths = {
  '/me': { get: { 'x-permission': 'authenticated', responses: { '200': {}, '401': {} } } },
  '/leads': {
    get: { 'x-permission': 'crm.lead.view', responses: { '200': {} } },
    post: { 'x-permission': 'crm.lead.create', responses: { '201': {} } },
  },
};

describe('diffOpenApi', () => {
  it('passes when implemented operations match the contract', () => {
    const generated: Paths = {
      '/me': { get: { 'x-permission': 'authenticated', responses: { '200': {}, '401': {} } } },
    };
    expect(diffOpenApi(contract, generated)).toEqual({
      problems: [],
      implemented: 1,
      contracted: 3,
    });
  });

  it('reports a missing operation, a permission drift and an undeclared status', () => {
    const generated: Paths = {
      '/me': { get: { 'x-permission': 'authenticated', responses: { '200': {}, '500': {} } } },
      '/leads': { get: { 'x-permission': 'crm.lead.edit', responses: { '200': {} } } },
      '/secret': { delete: { 'x-permission': 'authenticated', responses: {} } },
    };
    expect(diffOpenApi(contract, generated).problems).toEqual([
      'GET /me: response 500 not in contract',
      'GET /leads: x-permission crm.lead.edit ≠ contract crm.lead.view',
      'DELETE /secret: not in docs/api/openapi.yaml',
    ]);
  });
});
