'use server';
// BFF actions of the customer group pages (T-537). The API checks the rule, the permissions, the
// version and the account scope; these check the shape and forward with the session's token.
import {
  GROUP_ATTRIBUTES,
  GROUP_KEY,
  GROUP_KINDS,
  MAX_VALUES,
  type CustomerGroup,
  type GroupKind,
  type GroupPreview,
  type GroupRule,
} from '../../../../features/crm/group-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;
const json = { 'content-type': 'application/json' };

function validRule(rule: GroupRule) {
  return (
    Array.isArray(rule.any) &&
    rule.any.length <= 10 &&
    rule.any.every(
      (set) =>
        set.all.length >= 1 &&
        set.all.length <= 10 &&
        set.all.every(
          (item) =>
            GROUP_ATTRIBUTES.includes(item.attribute) &&
            (item.op === 'in' || item.op === 'not_in') &&
            item.values.length >= 1 &&
            item.values.length <= MAX_VALUES &&
            item.values.every((value) => typeof value === 'string' && value.length <= 200),
        ),
    )
  );
}

const validName = (name: unknown) => typeof name === 'string' && name.trim().length <= 120;

export interface GroupInput {
  key: string;
  name: string;
  kind: GroupKind;
  rule?: GroupRule;
}

export async function createGroup(input: GroupInput): Promise<Outcome<CustomerGroup>> {
  const shaped =
    GROUP_KEY.test(input.key) &&
    validName(input.name) &&
    GROUP_KINDS.includes(input.kind) &&
    (input.rule === undefined || validRule(input.rule));
  if (!shaped) return invalid;
  return callApi('/customer-groups', post(input));
}

export async function editGroup(
  target: { id: string; version: number },
  patch: { name?: string; rule?: GroupRule },
): Promise<Outcome<CustomerGroup>> {
  const shaped =
    UUID.test(target.id) &&
    Number.isSafeInteger(target.version) &&
    (patch.name === undefined || validName(patch.name)) &&
    (patch.rule === undefined || validRule(patch.rule));
  if (!shaped) return invalid;
  return callApi(`/customer-groups/${target.id}`, {
    method: 'PATCH',
    headers: { ...json, 'if-match': `"${target.version}"` },
    body: JSON.stringify(patch),
  });
}

export async function deleteGroup(target: { id: string; version: number }) {
  if (!UUID.test(target.id) || !Number.isSafeInteger(target.version)) return invalid;
  return callApi<unknown>(`/customer-groups/${target.id}`, {
    method: 'DELETE',
    headers: { 'if-match': `"${target.version}"` },
  });
}

export async function previewGroup(rule: GroupRule): Promise<Outcome<GroupPreview>> {
  if (!validRule(rule)) return invalid;
  return callApi('/customer-groups/preview', post({ rule }));
}

export async function setMember(input: {
  groupId: string;
  accountId: string;
  manual: 'include' | 'exclude' | null;
}): Promise<Outcome<{ account_id: string; member: boolean }>> {
  const shaped =
    UUID.test(input.groupId) &&
    UUID.test(input.accountId) &&
    (input.manual === null || input.manual === 'include' || input.manual === 'exclude');
  if (!shaped) return invalid;
  return callApi(`/customer-groups/${input.groupId}/members/${input.accountId}`, {
    method: 'PUT',
    headers: json,
    body: JSON.stringify({ manual: input.manual }),
  });
}
