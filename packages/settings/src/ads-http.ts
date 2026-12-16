// An ad platform connector the system admin defines as one HTTP request (T-508, MKT-008; owner
// 2026-12-16: the platform is set up by the system admin, a generic template, no presets): the
// request reads a day range of the account's daily figures; `items` is the answer's array of rows
// and `fields` the paths inside each row. The whole definition, secrets included, is the ad
// account's connector secret (`conf.secret_ref`, never returned). Requests use the SMS panel's
// request shape and rules (sms-http.ts): fixed scheme and host, fixed placeholders only.
import { z } from 'zod';
import { placeholdersOf, smsHttpTemplateSchema } from './sms-http.ts';

export const ADS_SECRETS = ['api_key', 'username', 'password'] as const;
/** `{from}`/`{to}` are Gregorian `YYYY-MM-DD`, the `_jalali` ones `YYYY/MM/DD`; `{account}` is
 * the ad account's id on the platform. */
export const ADS_VALUES = ['from', 'to', 'from_jalali', 'to_jalali', 'account'] as const;

// The SMS panel's request schema (method, fixed-origin URL, headers, body, success check).
const requestSchema = smsHttpTemplateSchema.shape.health;

const path = z
  .string()
  .max(200)
  .regex(/^[\w$-]+(\.[\w$-]+)*$/);

const secret = z
  .string()
  .min(1)
  .max(500)
  .regex(/^[^\s\p{Cc}]+$/u);

export const adsHttpSecretsSchema = z.strictObject({
  api_key: secret.optional(),
  username: secret.optional(),
  password: secret.optional(),
});

export const adsHttpTemplateSchema = z.strictObject({
  request: requestSchema,
  /** Path of the rows array in the answer; empty when the answer itself is the array. */
  items: path.or(z.literal('')),
  fields: z.strictObject({
    ad_set_id: path,
    day: path,
    spend: path,
    impressions: path,
    clicks: path,
    currency: path.optional(),
  }),
  /** `toman`: spend is in tomans for an IRR account (×10); `micros`: millionths (÷1 000 000). */
  spend_unit: z.enum(['unit', 'toman', 'micros']).default('unit'),
  /** Recent days read again on every pull: platforms revise them. */
  lookback_days: z.number().int().min(1).max(30).default(3),
});
export type AdsHttpTemplate = z.infer<typeof adsHttpTemplateSchema>;

export const adsHttpSchema = adsHttpTemplateSchema
  .extend({ secrets: adsHttpSecretsSchema })
  .superRefine((definition, context) => {
    const secrets = new Set(Object.keys(definition.secrets));
    for (const name of placeholdersOf(definition.request)) {
      const isSecret = (ADS_SECRETS as readonly string[]).includes(name);
      if (!isSecret && !(ADS_VALUES as readonly string[]).includes(name))
        context.addIssue({
          code: 'custom',
          path: ['request'],
          message: `unknown placeholder {${name}}`,
        });
      if (isSecret && !secrets.has(name))
        context.addIssue({ code: 'custom', path: ['secrets', name], message: 'secret missing' });
    }
  });
export type AdsHttpDefinition = z.infer<typeof adsHttpSchema>;

/** The stored definition, or null when it is not valid. */
export function parseAdsHttpDefinition(text: string): AdsHttpDefinition | null {
  try {
    const parsed = adsHttpSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
