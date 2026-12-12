// Creates namespace `lavin_crm` and the core modules if missing (idempotent). Every module has the
// ownership fields Lavin's RBAC needs (ADR-001 §3); business fields beyond these are admin-owned.
import type { CortezaClient, CortezaField, CortezaModule } from './corteza.ts';

const ownership: CortezaField[] = ['tenant_id', 'team_id', 'bu_id', 'owner_user_id'].map(
  (name) => ({
    name,
    kind: 'String',
    label: name,
  }),
);

const text = (name: string, label: string): CortezaField => ({ name, kind: 'String', label });

const documentFields = [
  text('issue_key', 'شناسه درخواست'),
  text('issue_hash', 'اثر انگشت درخواست'),
  text('title', 'عنوان'),
  text('deal_id', 'معامله'),
  text('contact_id', 'مخاطب'),
  text('template_key', 'قالب سند'),
];

export const CORE_MODULES: Record<string, { name: string; fields: CortezaField[] }> = {
  quote: { name: 'Quote', fields: documentFields },
  contract: { name: 'Contract', fields: documentFields },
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
      // T-104: the remaining fields of the Lead contract (docs/api/openapi.yaml).
      text('full_name', 'نام و نام خانوادگی'),
      text('email', 'ایمیل'),
      text('company_name', 'شرکت'),
      text('source_ref', 'شناسه منبع'),
      text('campaign_id', 'کمپین'),
      text('consent_id', 'رضایت'),
      ...['source', 'medium', 'campaign', 'term', 'content'].map((part) =>
        text(`utm_${part}`, `UTM ${part}`),
      ),
      { name: 'score_override', kind: 'Number', label: 'امتیاز دستی' },
      // T-538: the customer account a lead belongs to (group-based assignment).
      text('account_id', 'حساب'),
    ],
  },
  account: {
    name: 'Account',
    fields: [
      text('title', 'نام'),
      text('industry', 'صنعت'),
      // T-536: classification (keys of the tenant lists) and address; older records stay empty.
      text('customer_type', 'تیپ مشتری'),
      text('tier', 'رده'),
      text('country', 'کشور'),
      text('province', 'استان'),
      text('city', 'شهر'),
      text('postal_code', 'کد پستی'),
      text('address_line', 'نشانی'),
    ],
  },
  contact: {
    name: 'Contact',
    fields: [
      text('title', 'نام'),
      text('phone', 'تلفن'),
      text('email', 'ایمیل'),
      text('account_id', 'حساب'),
    ],
  },
  deal: {
    name: 'Deal',
    fields: [
      text('title', 'عنوان'),
      { name: 'amount', kind: 'Number', label: 'مبلغ' },
      text('stage', 'مرحله'),
      text('contact_id', 'مخاطب'),
      text('account_id', 'حساب'),
      // T-109: the pipeline version a deal started on keeps its rules (SALE-005).
      text('pipeline_key', 'خط فروش'),
      { name: 'pipeline_version', kind: 'Number', label: 'نسخه خط فروش' },
      text('lost_reason', 'علت از دست رفتن'),
      text('stage_note', 'یادداشت مرحله'),
      // T-329: the lead the deal came from, for campaign attribution of its revenue.
      text('lead_id', 'لید'),
      // T-504: the day an open deal is expected to close (ISO date) and its forecast category.
      text('expected_close', 'تاریخ بستن مورد انتظار'),
      text('forecast_category', 'دسته پیش‌بینی'),
    ],
  },
};

/** Adds fields of CORE_MODULES that an existing module lacks; existing fields stay as they are. */
async function upgradeModule(
  client: CortezaClient,
  namespaceId: string,
  module: CortezaModule,
  wanted: CortezaField[],
) {
  const missing = wanted.filter((field) => !module.fields.some((item) => item.name === field.name));
  if (!missing.length) return;
  await client.request('POST', `/compose/namespace/${namespaceId}/module/${module.moduleID}`, {
    name: module.name,
    handle: module.handle,
    fields: [...module.fields, ...missing],
  });
}

/** Creates namespace and modules, or adds new fields to existing modules (idempotent). */
export async function ensureCrmSchema(client: CortezaClient, slug = 'lavin_crm'): Promise<string> {
  let namespace = (await client.namespaces(slug)).set[0];
  namespace ??= await client.request<{ namespaceID: string; slug: string }>(
    'POST',
    '/compose/namespace/',
    { name: 'Lavin CRM', slug, enabled: true },
  );
  const modules = (await client.modules(namespace.namespaceID)).set;
  for (const [handle, definition] of Object.entries(CORE_MODULES)) {
    const wanted = [...definition.fields, ...ownership];
    const module = modules.find((item) => item.handle === handle);
    if (module) await upgradeModule(client, namespace.namespaceID, module, wanted);
    else
      await client.request('POST', `/compose/namespace/${namespace.namespaceID}/module/`, {
        name: definition.name,
        handle,
        fields: wanted,
      });
  }
  return namespace.namespaceID;
}
