// Server-side reads of the customer group pages (T-537); `null` means the API refused or hides it.
import { IRAN_PROVINCES, type Locale, type Translate } from '@lavin/i18n';
import type { Session } from '../../lib/auth/store.ts';
import type { Choice } from './account-model.ts';
import type { CustomerGroup, GroupAccount } from './group-model.ts';
import type { Lists } from './GroupRuleEditor.tsx';
import { loadChoices, readJson } from './load.ts';

export async function loadGroups(session: Session) {
  const body = await readJson<{ items: CustomerGroup[] }>(session, '/customer-groups');
  return body?.items ?? null;
}

export function loadGroup(session: Session, id: string) {
  return readJson<CustomerGroup>(session, `/customer-groups/${id}`);
}

export async function loadMembers(session: Session, id: string, state: 'member' | 'excluded') {
  const path = `/customer-groups/${id}/members?state=${state}&limit=200`;
  const body = await readJson<{ items: GroupAccount[] }>(session, path);
  return body?.items ?? [];
}

/** Groups for the account list filter; none without `crm.group.view`. */
export async function groupChoices(session: Session): Promise<Choice[]> {
  const groups = await loadGroups(session);
  return (groups ?? []).map((group) => ({ key: group.key, label: group.name }));
}

const options = (items: Choice[]) => items.map((item) => ({ value: item.key, label: item.label }));

/** What the rule editor offers for the listed attributes: the tenant's lists and the provinces. */
export async function ruleLists(session: Session, t: Translate, locale: Locale): Promise<Lists> {
  const choices = await loadChoices(session);
  const provinces = IRAN_PROVINCES.map((code) => ({ value: code, label: t(`province.${code}`) }));
  return {
    customer_type: options(choices.customer_types),
    tier: options(choices.tiers),
    industry: options(choices.industries),
    province: provinces.sort((a, b) => a.label.localeCompare(b.label, locale)),
  };
}
