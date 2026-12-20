// Account classification and address (T-536, SALE-010). The edge checks the shape of each field;
// here a customer type or tier must be a key of the tenant's lists, and an address in Iran needs a
// province code from the list in code and a ten-digit postal code. A value outside these is 422.
import type { Access } from '@lavin/authz';
import { recordIdOf } from '@lavin/crm-adapter';
import { isIranPostalCode, isIranProvince, normalizePostalCode } from '@lavin/i18n';
import {
  crmLists,
  CUSTOMER_TIERS_KEY,
  CUSTOMER_TYPES_KEY,
  INDUSTRIES_KEY,
  labelIn,
  type CrmListItem,
  type CrmLists,
} from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { userLocale } from '../orgs/index.ts';
import type { CrmOptions } from './options.ts';

const KEY = z.string().regex(/^[a-z0-9_]{1,40}$/);
const text = (max: number) => z.string().trim().min(1).max(max);

/** Edge schemas of the account fields besides the name. */
export const ACCOUNT_FIELD_SCHEMAS: Record<string, z.ZodType<string>> = {
  industry: text(200),
  customer_type: KEY,
  tier: KEY,
  country: z.string().regex(/^[A-Za-z]{2}$/),
  province: text(100),
  city: text(100),
  postal_code: text(20),
  address_line: text(300),
};
export const ACCOUNT_FIELDS = ['name', ...Object.keys(ACCOUNT_FIELD_SCHEMAS)];
/** ISO 3166-1 alpha-2 of an account created without a country. */
export const DEFAULT_COUNTRY = 'IR';

type Input = Record<string, unknown>;
interface Address {
  country: string;
  province?: string | undefined;
  postal_code?: string | undefined;
}

const inList = (items: CrmListItem[], key: unknown) => items.some((item) => item.key === key);
const stringOf = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

/** The 422 problem code of an account change, or null when it may be stored. */
export function accountProblem(input: Input, lists: CrmLists, address: Address): string | null {
  // `null` clears the key (T-581), which no list has to hold.
  const type = stringOf(input['customer_type']);
  if (type !== undefined && !inList(lists[CUSTOMER_TYPES_KEY], type))
    return 'UNKNOWN_CUSTOMER_TYPE';
  const tier = stringOf(input['tier']);
  if (tier !== undefined && !inList(lists[CUSTOMER_TIERS_KEY], tier)) return 'UNKNOWN_TIER';
  if (address.country.toUpperCase() !== DEFAULT_COUNTRY) return null;
  if (address.province && !isIranProvince(address.province)) return 'INVALID_PROVINCE';
  if (address.postal_code && !isIranPostalCode(normalizePostalCode(address.postal_code)))
    return 'INVALID_POSTAL_CODE';
  return null;
}

/** The address after the change; on an edit, stored values fill what the change leaves out (a
 * field the change clears with `null` stays empty). */
async function addressAfter(options: CrmOptions, access: Access, input: Input, id?: string) {
  const touched = ['country', 'province', 'postal_code'].some((field) => field in input);
  const recordId = id && touched ? recordIdOf(access.tenantId, 'account', id) : null;
  const stored = recordId ? await options.crm.get(access, 'account', recordId) : null;
  const value = (field: string) =>
    field in input ? stringOf(input[field]) : stringOf(stored?.fields[field]);
  return {
    country: value('country') ?? DEFAULT_COUNTRY,
    province: value('province'),
    postal_code: value('postal_code'),
  };
}

/** Checks a create (no `id`) or an edit of account `id` against the tenant's lists and rules. */
export async function checkAccount(options: CrmOptions, access: Access, input: Input, id?: string) {
  const [lists, address] = await Promise.all([
    crmLists(options.pool, access.tenantId),
    addressAfter(options, access, input, id),
  ]);
  return accountProblem(input, lists, address);
}

const choice = z.object({ key: z.string(), label: z.string() });
const choices = z.object({
  customer_types: z.array(choice),
  tiers: z.array(choice),
  industries: z.array(choice),
});

/** GET /accounts/choices: the tenant's lists with labels in the caller's language. */
export function accountChoiceRoutes(options: CrmOptions): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      '/accounts/choices',
      {
        config: { permission: 'crm.account.view' },
        schema: { tags: ['crm'], response: { 200: choices } },
      },
      async (request) => {
        const access = request.access as Access;
        const [lists, locale] = await Promise.all([
          crmLists(options.pool, access.tenantId),
          userLocale(options.pool, access),
        ]);
        const labelled = (items: CrmListItem[]) =>
          items.map((item) => ({ key: item.key, label: labelIn(item.label, locale) }));
        return {
          customer_types: labelled(lists[CUSTOMER_TYPES_KEY]),
          tiers: labelled(lists[CUSTOMER_TIERS_KEY]),
          industries: labelled(lists[INDUSTRIES_KEY]),
        };
      },
    );
  };
}
