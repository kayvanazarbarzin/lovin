// Creates namespace `lavin_crm` and the core modules if missing (idempotent). Every module has the
// ownership fields Lavin's RBAC needs (ADR-001 §3); business fields beyond these are admin-owned.
import type { CortezaClient, CortezaField } from './corteza.ts';

const ownership: CortezaField[] = ['tenant_id', 'team_id', 'bu_id', 'owner_user_id'].map(
  (name) => ({
    name,
    kind: 'String',
    label: name,
  }),
);

const text = (name: string, label: string): CortezaField => ({ name, kind: 'String', label });

export const CORE_MODULES: Record<string, { name: string; fields: CortezaField[] }> = {
  lead: {
    name: 'Lead',
    fields: [
      text('title', 'عنوان'),
      text('phone', 'تلفن'),
      text('source', 'منبع'),
      {
        name: 'status',
        kind: 'Select',
        label: 'وضعیت',
        options: { options: ['new', 'contacted', 'qualified', 'disqualified', 'converted'] },
      },
      { name: 'score', kind: 'Number', label: 'امتیاز' },
    ],
  },
  account: { name: 'Account', fields: [text('title', 'نام'), text('industry', 'صنعت')] },
  contact: {
    name: 'Contact',
    fields: [text('title', 'نام'), text('phone', 'تلفن'), text('email', 'ایمیل')],
  },
  deal: {
    name: 'Deal',
    fields: [
      text('title', 'عنوان'),
      { name: 'amount', kind: 'Number', label: 'مبلغ' },
      text('stage', 'مرحله'),
    ],
  },
};

export async function ensureCrmSchema(client: CortezaClient, slug = 'lavin_crm'): Promise<string> {
  let namespace = (await client.namespaces(slug)).set[0];
  namespace ??= await client.request<{ namespaceID: string; slug: string }>(
    'POST',
    '/compose/namespace/',
    {
      name: 'Lavin CRM',
      slug,
      enabled: true,
    },
  );
  const existing = new Set(
    (await client.modules(namespace.namespaceID)).set.map((module) => module.handle),
  );
  for (const [handle, definition] of Object.entries(CORE_MODULES)) {
    if (existing.has(handle)) continue;
    await client.request('POST', `/compose/namespace/${namespace.namespaceID}/module/`, {
      name: definition.name,
      handle,
      fields: [...definition.fields, ...ownership],
    });
  }
  return namespace.namespaceID;
}
