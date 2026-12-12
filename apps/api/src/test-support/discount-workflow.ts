import { randomUUID } from 'node:crypto';
import { discountApproval, quoteApproval, toBpmnXml, toDmnXml } from '@lavin/bpmn';
import type { FlowableClient } from '@lavin/workflow-facade';
import { expect } from 'vitest';

/** Up to 12.5 % needs no approval, up to 20 % none for the `partners` group (T-538). */
export function exampleDiscountPolicy() {
  const table = {
    ...discountApproval,
    rules: [
      { id: 'partners', inputs: ['<= 20', '"partners"'], outputs: ['"none"'] },
      { id: 'low', inputs: ['<= 12.5', '-'], outputs: ['"none"'] },
      { id: 'high', inputs: ['-', '-'], outputs: ['"sales_manager"'] },
    ],
  };
  return toDmnXml(table);
}

export async function checkQuoteRoutes(engine: FlowableClient, tenant: string) {
  await engine.deployVersion({
    id: randomUUID(),
    tenantId: tenant,
    xml: await toBpmnXml(quoteApproval),
  });
  for (const [discountPercent, customerGroups, next] of [
    [12.5, [], 'dispatch'],
    [15, [], 'manager_approval'],
    [15, ['retail', 'partners'], 'dispatch'],
  ] as const) {
    const variables = { discountPercent, customerGroups: [...customerGroups] };
    const run = await engine.startInTenant(tenant, quoteApproval.key, variables);
    const [draftTask] = await engine.tasks(run.id);
    if (!draftTask) throw new Error('Missing quote draft');
    await engine.complete(draftTask.id, {});
    expect((await engine.tasks(run.id))[0]?.taskDefinitionKey).toBe(next);
  }
}
