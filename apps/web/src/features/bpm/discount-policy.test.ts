import { discountApproval, evaluateDecision, fromDmnXml, toDmnXml } from '@lavin/bpmn';
import { expect, it } from 'vitest';
import { policyTable, readBands } from './discount-policy.ts';

it('requires an explicit workflow choice for the legacy director band', () => {
  const bands = readBands(discountApproval) ?? [];
  expect(bands.at(-1)?.route).toBe('');
  expect(policyTable(bands)).toBeNull();
});

it('round trips inclusive Persian thresholds and routes through executable DMN', async () => {
  const bands = [
    { limit: '۱۲٫۵', route: 'none' },
    { limit: '', route: 'sales_manager' },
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
