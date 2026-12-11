// Reads the customer classification lists (kept apart from crm-lists.ts: values.ts imports the
// catalog, which imports the list definitions).
import {
  CRM_LIST_DEFAULTS,
  crmListSchema,
  type CrmListItem,
  type CrmListKey,
} from './crm-lists.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];
export type CrmLists = Record<CrmListKey, CrmListItem[]>;

/** The tenant's active lists; a list without a valid stored value is its default. */
export async function crmLists(db: Database, tenantId: string): Promise<CrmLists> {
  const keys = Object.keys(CRM_LIST_DEFAULTS) as CrmListKey[];
  const values = await activeValues(db, tenantId, 'prod', keys);
  const entries = keys.map((key) => {
    const parsed = crmListSchema.safeParse(values.get(key)?.value);
    return [key, parsed.success ? parsed.data : CRM_LIST_DEFAULTS[key]];
  });
  return Object.fromEntries(entries) as CrmLists;
}
