// The P0 decision tables (ADR-002, PRD §10.4). Durations are ISO-8601; the complaint process uses
// `slaDuration` as its SLA timer, so a table change re-times new complaints without a BPMN change.
// The complaint and discount tables carry a customer-group column (T-538), `-` in the samples: a
// tenant adds rows for its groups (e.g. VIP + high → a shorter SLA) above the general ones.
import { GROUP_VARIABLE, type DecisionInput, type DecisionTable } from './dmn.ts';

const groupInput: DecisionInput = {
  id: 'group_in',
  label: 'گروه مشتری',
  variable: GROUP_VARIABLE,
  type: 'group',
};

export interface ComplaintSlas {
  critical: string;
  high: string;
  medium: string;
  low: string;
}

export const DEFAULT_COMPLAINT_SLAS: ComplaintSlas = {
  critical: 'PT1H',
  high: 'PT4H',
  medium: 'P1D',
  low: 'P3D',
};

/** Complaint severity → SLA duration; an unknown severity gets the medium SLA. */
export function complaintSeverity(slas: ComplaintSlas = DEFAULT_COMPLAINT_SLAS): DecisionTable {
  const levels = ['critical', 'high', 'medium', 'low'] as const;
  return {
    key: 'complaint-severity',
    name: 'شدت شکایت و مهلت',
    hitPolicy: 'FIRST',
    inputs: [{ id: 'severity_in', label: 'شدت', variable: 'severity', type: 'string' }, groupInput],
    outputs: [{ id: 'sla_out', label: 'مهلت', name: 'slaDuration', type: 'string' }],
    rules: [
      ...levels.map((level) => ({
        id: `rule_${level}`,
        inputs: [`"${level}"`, '-'],
        outputs: [`"${slas[level]}"`],
      })),
      { id: 'rule_other', inputs: ['-', '-'], outputs: [`"${slas.medium}"`] },
    ],
  };
}

/** New lead → queue: hot leads first, phone leads to the phone desk, the rest to the general queue. */
export const leadRouting: DecisionTable = {
  key: 'lead-routing',
  name: 'مسیریابی سرنخ',
  hitPolicy: 'FIRST',
  inputs: [
    { id: 'score_in', label: 'امتیاز', variable: 'score', type: 'number' },
    { id: 'source_in', label: 'منبع', variable: 'source', type: 'string' },
  ],
  outputs: [{ id: 'queue_out', label: 'صف', name: 'queue', type: 'string' }],
  rules: [
    { id: 'rule_hot', inputs: ['>= 70', '-'], outputs: ['"hot"'] },
    { id: 'rule_phone', inputs: ['-', '"phone"'], outputs: ['"phone-desk"'] },
    { id: 'rule_general', inputs: ['-', '-'], outputs: ['"general"'] },
  ],
};

/** Discount percent → who approves it. */
export const discountApproval: DecisionTable = {
  key: 'discount-approval',
  name: 'تأیید تخفیف',
  hitPolicy: 'FIRST',
  inputs: [
    { id: 'discount_in', label: 'درصد تخفیف', variable: 'discountPercent', type: 'number' },
    groupInput,
  ],
  outputs: [{ id: 'approver_out', label: 'تأییدکننده', name: 'approver', type: 'string' }],
  rules: [
    { id: 'rule_none', inputs: ['<= 5', '-'], outputs: ['"none"'] },
    { id: 'rule_manager', inputs: ['<= 15', '-'], outputs: ['"sales_manager"'] },
    { id: 'rule_director', inputs: ['-', '-'], outputs: ['"director"'] },
  ],
};
