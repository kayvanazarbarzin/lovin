// Reads the tenant's VAT percent (kept apart from the schema: values.ts imports the catalog, which
// imports the schema).
import { SALES_VAT_DEFAULT, SALES_VAT_KEY, salesVatSchema, type SalesVat } from './sales-vat.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active VAT setting, else 0 %. */
export async function readSalesVat(db: Database, tenantId: string): Promise<SalesVat> {
  const values = await activeValues(db, tenantId, 'prod', [SALES_VAT_KEY]);
  const parsed = salesVatSchema.safeParse(values.get(SALES_VAT_KEY)?.value);
  return parsed.success ? parsed.data : SALES_VAT_DEFAULT;
}
