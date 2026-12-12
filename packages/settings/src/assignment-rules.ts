// Customer-group assignment (T-538, owner 2026-12-12): a new lead or deal whose account is in a
// rule's group goes to that rule's team (and owner, if one is named); the first matching rule wins.
// The test hook (registered by the Core API) checks that every group, team and owner exists.
import { z } from 'zod';

export const ASSIGNMENT_RULES_KEY = 'crm.assignment_rules';
export const ASSIGNMENT_RULES_TEST = 'crm.test_assignment_rules';

const assignmentRule = z.strictObject({
  group: z.string().regex(/^[a-z0-9_]{1,40}$/u),
  team_id: z.guid(),
  owner_user_id: z.guid().optional(),
});

export const assignmentRulesSchema = z.strictObject({
  rules: z.array(assignmentRule).max(50),
});
export type AssignmentRules = z.infer<typeof assignmentRulesSchema>;
export type AssignmentRule = AssignmentRules['rules'][number];
