import { randomUUID } from 'node:crypto';
import { discountApproval, quoteApproval, toBpmnXml, toDmnXml } from '@lavin/bpmn';
import type { FlowableClient } from '@lavin/workflow-facade';
import { expect } from 'vitest';

export function exampleDiscountPolicy() {
  const table = {
    ...discountApproval,
    rules: [
      { id: 'low', inputs: ['<= 12.5'], outputs: ['"none"'] },
      { id: 'high', inputs: ['-'], outputs: ['"sales_manager"'] },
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
  for (const [discountPercent, next] of [
    [12.5, 'dispatch'],
    [12.51, 'manager_approval'],
  ] as const) {
    const run = await engine.startInTenant(tenant, quoteApproval.key, { discountPercent });
    const [draftTask] = await engine.tasks(run.id);
    if (!draftTask) throw new Error('Missing quote draft');
    await engine.complete(draftTask.id, {});
    expect((await engine.tasks(run.id))[0]?.taskDefinitionKey).toBe(next);
  }
}
