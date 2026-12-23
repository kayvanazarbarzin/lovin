// Plain-text Timeline 360 of a contact for AI summaries and suggestions (T-306): the newest 50
// items, each source scoped as in GET /contacts/{id}/timeline; undefined when the contact is not
// visible to the caller.
import type { Access } from '@lavin/authz';
import { recordIdOf, type CrmRepository } from '@lavin/crm-adapter';
import type { Pool } from 'pg';
import { contactTimeline } from './timeline.ts';

export async function timelineDigest(
  deps: { pool: Pool; crm: CrmRepository },
  access: Access,
  contactId: string,
) {
  const contactRef = recordIdOf(access.tenantId, 'contact', contactId);
  const contact = contactRef ? await deps.crm.get(access, 'contact', contactRef) : null;
  if (!contact || !contactRef) return undefined;
  const { items } = await contactTimeline(deps.pool, access, { contactId, contactRef, limit: 50 });
  return items
    .reverse()
    .map((item) => `[${item.at}] ${item.type}: ${item.summary ?? item.outcome ?? item.state ?? ''}`)
    .join('\n');
}
