// The tenant's value-added tax percent (T-554; owner 2026-12-16: VAT is computed in Lavin from an
// organization setting). No rate is assumed: 0 until the admin sets the current one.
import { z } from 'zod';

export const SALES_VAT_KEY = 'sales.vat';
export const salesVatSchema = z.strictObject({
  percent: z.number().min(0).max(100).multipleOf(0.01),
});
export type SalesVat = z.infer<typeof salesVatSchema>;
export const SALES_VAT_DEFAULT: SalesVat = { percent: 0 };
