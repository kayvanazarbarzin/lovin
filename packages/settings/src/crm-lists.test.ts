import { describe, expect, it } from 'vitest';
import { CATALOG, valueSchema } from './catalog.ts';
import { CRM_LIST_DEFAULTS } from './crm-lists.ts';

const definition = (key: string) => {
  const found = CATALOG.find((item) => item.key === key);
  if (!found) throw new Error(`${key} missing`);
  return found;
};

describe('customer classification lists (T-536)', () => {
  it('each list is a catalog setting whose default passes its own schema', () => {
    for (const [key, list] of Object.entries(CRM_LIST_DEFAULTS)) {
      const setting = definition(key);
      expect(setting.defaultValue).toEqual(list);
      expect(valueSchema(setting).safeParse(list).success).toBe(true);
    }
  });

  it('refuses duplicate keys, bad keys and an empty label', () => {
    const schema = valueSchema(definition('crm.customer_tiers'));
    const label = { fa: 'رده', en: 'Tier' };
    expect(
      schema.safeParse([
        { key: 'a', label },
        { key: 'a', label },
      ]).success,
    ).toBe(false);
    expect(schema.safeParse([{ key: 'A b', label }]).success).toBe(false);
    expect(schema.safeParse([{ key: 'a', label: { fa: ' ' } }]).success).toBe(false);
    expect(schema.safeParse([{ key: 'vip', label: 'ویژه' }]).success).toBe(true);
  });
});
