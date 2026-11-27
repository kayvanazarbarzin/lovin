import { complaintSeverity, discountApproval, leadRouting } from '@lavin/bpmn';
import { describe, expect, it } from 'vitest';
import { definitionKey } from './useDecisionTable.ts';

describe('decision table editor', () => {
  it('derives a definition key the workflows API accepts', () => {
    const keys = [complaintSeverity(), leadRouting, discountApproval].map(definitionKey);
    expect(keys).toEqual(['DMN-COMPLAINT-SEVERITY', 'DMN-LEAD-ROUTING', 'DMN-DISCOUNT-APPROVAL']);
    for (const key of keys) expect(key).toMatch(/^[A-Z]+-[A-Z0-9-]+$/);
  });
});
