// Customer classification lists (T-536, SALE-010): the customer types, tiers and industries an
// account may carry. Accounts store the item key; the label is what people read and edit
// (`{ fa, en? }`, T-352). The admin edits each list in /admin/settings (KPI-06).
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';
import { localizedLabel, type Label } from './labels.ts';

export const CUSTOMER_TYPES_KEY = 'crm.customer_types';
export const CUSTOMER_TIERS_KEY = 'crm.customer_tiers';
export const INDUSTRIES_KEY = 'crm.industries';
export type CrmListKey =
  typeof CUSTOMER_TYPES_KEY | typeof CUSTOMER_TIERS_KEY | typeof INDUSTRIES_KEY;

export const crmListSchema = z
  .array(
    z.strictObject({
      key: z.string().regex(/^[a-z0-9_]{1,40}$/),
      label: localizedLabel(100),
    }),
  )
  .max(200)
  .refine(
    (items) => new Set(items.map((item) => item.key)).size === items.length,
    'list keys must be unique',
  );
export type CrmListItem = { key: string; label: Label };

const item = (key: string, fa: string, en: string): CrmListItem => ({ key, label: { fa, en } });

export const CRM_LIST_DEFAULTS: Readonly<Record<CrmListKey, CrmListItem[]>> = {
  [CUSTOMER_TYPES_KEY]: [
    item('company', 'شرکت خصوصی', 'Private company'),
    item('government', 'سازمان دولتی', 'Government body'),
    item('individual', 'شخص حقیقی', 'Individual'),
  ],
  [CUSTOMER_TIERS_KEY]: [
    item('strategic', 'راهبردی', 'Strategic'),
    item('key', 'کلیدی', 'Key'),
    item('regular', 'عادی', 'Regular'),
  ],
  [INDUSTRIES_KEY]: [
    item('software', 'نرم‌افزار و فناوری اطلاعات', 'Software and IT'),
    item('manufacturing', 'تولید و صنعت', 'Manufacturing'),
    item('retail', 'بازرگانی و خرده‌فروشی', 'Trade and retail'),
    item('finance', 'بانک، بیمه و مالی', 'Banking, insurance and finance'),
    item('health', 'سلامت و درمان', 'Health care'),
    item('education', 'آموزش', 'Education'),
    item('construction', 'ساختمان و عمران', 'Construction'),
    item('services', 'خدمات', 'Services'),
  ],
};

const LABELS: Readonly<Record<CrmListKey, string>> = {
  [CUSTOMER_TYPES_KEY]: 'فهرست تیپ‌های مشتری',
  [CUSTOMER_TIERS_KEY]: 'فهرست رده‌های مشتری',
  [INDUSTRIES_KEY]: 'فهرست صنعت‌های مشتری',
};

export const CRM_LIST_DEFINITIONS: SettingDefinition[] = Object.entries(CRM_LIST_DEFAULTS).map(
  ([key, defaultValue]) => ({
    key,
    valueType: 'json',
    scope: 'tenant',
    sensitivity: 'normal',
    requiresRestart: false,
    requiredPermission: 'admin.settings.change',
    defaultValue,
    labelFa: LABELS[key as CrmListKey],
  }),
);

export const CRM_LIST_SCHEMAS: Record<string, z.ZodType> = Object.fromEntries(
  Object.keys(CRM_LIST_DEFAULTS).map((key) => [key, crmListSchema]),
);
