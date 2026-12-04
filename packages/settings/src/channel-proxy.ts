// Outbound proxy for social channel providers (owner decision 2026-12-04, T-203): a system admin
// sets one HTTP/HTTPS proxy per tenant and picks which providers use it. The password is never in
// the setting: `password_secret` names a write-only secret (PUT /admin/secrets/{name}).
import { z } from 'zod';

export const CHANNEL_PROXY_KEY = 'channels.proxy';
export const PROXY_PROVIDERS = ['telegram', 'bale', 'rubika'] as const;
export type ProxyProvider = (typeof PROXY_PROVIDERS)[number];

export const channelProxySchema = z.strictObject({
  /** Proxy endpoint only: credentials in the URL are refused so they never sit in a setting. */
  url: z
    .url({ protocol: /^https?$/ })
    .max(500)
    .refine((value) => {
      const url = new URL(value);
      return !url.username && !url.password;
    }, 'credentials belong in password_secret, not in the URL'),
  username: z.string().min(1).max(200).optional(),
  password_secret: z
    .string()
    .max(128)
    .regex(/^[a-z_]+(\.[a-z0-9_]+)+$/)
    .optional(),
  providers: z.array(z.enum(PROXY_PROVIDERS)).min(1).max(PROXY_PROVIDERS.length),
});
export type ChannelProxySetting = z.infer<typeof channelProxySchema>;
