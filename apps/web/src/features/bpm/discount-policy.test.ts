import { discountApproval, evaluateDecision, fromDmnXml, toDmnXml } from '@lavin/bpmn';
import { expect, it } from 'vitest';
import { policyTable, readBands, type Band } from './discount-policy.ts';

it('requires an explicit workflow choice for the legacy director band', () => {
  const bands = readBands(discountApproval) ?? [];
  expect(bands.at(-1)?.route).toBe('');
  expect(policyTable(bands)).toBeNull();
});

it('round trips inclusive Persian thresholds and routes through executable DMN', async () => {
  const bands = [
    { group: '', limit: '۱۲٫۵', route: 'none' },
    { group: '', limit: '', route: 'sales_manager' },
  ];
  const policy = policyTable(bands);
  if (!policy) throw new Error('Expected a valid policy');
  const table = await fromDmnXml(await toDmnXml(policy));
  expect(evaluateDecision(table, { discountPercent: 12.5 })?.outputs['approver']).toBe('none');
  expect(evaluateDecision(table, { discountPercent: 12.51 })?.outputs['approver']).toBe(
    'sales_manager',
  );
  expect(readBands(table)?.[0]?.limit).toBe('12.5');
  expect(policyTable([...bands.slice(0, 1), ...bands])).toBeNull();
});

it('T-538: gives a customer group its own limit, checked before everyone else', async () => {
  const bands: Band[] = [
    { group: 'partners', limit: '۲۰', route: 'none' },
    { group: 'vip', limit: '', route: 'none' },
    { group: '', limit: '10', route: 'none' },
    { group: '', limit: '', route: 'sales_manager' },
  ];
  const policy = policyTable(bands);
  if (!policy) throw new Error('Expected a valid policy');
  const table = await fromDmnXml(await toDmnXml(policy));
  const route = (discountPercent: number, customerGroups: string[]) =>
    evaluateDecision(table, { discountPercent, customerGroups })?.outputs['approver'];
  expect(route(15, ['partners'])).toBe('none');
  expect(route(15, [])).toBe('sales_manager');
  expect(route(80, ['vip'])).toBe('none');
  expect(readBands(table)?.map((band) => band.group)).toEqual(['partners', 'vip', '', '']);
  // A group row after an everyone row, a group closed by "any discount", a bad key: refused.
  expect(policyTable([bands[2], bands[0], bands[3]] as Band[])).toBeNull();
  expect(policyTable([bands[1], bands[1], bands[3]] as Band[])).toBeNull();
  expect(policyTable([{ ...bands[0], group: 'Bad Key' }, bands[3]] as Band[])).toBeNull();
});
