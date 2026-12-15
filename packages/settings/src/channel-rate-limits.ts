// Outbound send rate per channel account (T-212, ADR-005 §Channel 5): one token bucket per account
// in Valkey, shared by every worker process. Providers limit per bot token / mailbox, so the
// tenant sets one limit per provider and it applies to each account of that provider. Defaults
// stay below the documented Telegram limit (30 msg/s per bot); Bale, Rubika and SMTP publish no
// limit, so they get conservative values an admin can raise. `plugin` (T-548) applies to each account
// driven by a plugin adapter; `kavenegar` and `sms_http` (T-531) to each SMS line (the panels
// publish no rate, only IP blocks or 429 answers for too many calls).
import { z } from 'zod';

export const CHANNEL_RATE_LIMITS_KEY = 'channels.rate_limits';
export const RATE_LIMITED_PROVIDERS = [
  'telegram',
  'bale',
  'rubika',
  'email',
  'plugin',
  'kavenegar',
  'sms_http',
] as const;
export type RateLimitedProvider = (typeof RATE_LIMITED_PROVIDERS)[number];

const limitSchema = z.strictObject({
  /** Sustained sends per second. */
  per_second: z.number().positive().max(1000),
  /** Sends allowed at once after a quiet period. */
  burst: z.int().min(1).max(1000),
});
export type RateLimit = z.infer<typeof limitSchema>;

export const channelRateLimitsSchema = z.strictObject({
  telegram: limitSchema.optional(),
  bale: limitSchema.optional(),
  rubika: limitSchema.optional(),
  email: limitSchema.optional(),
  plugin: limitSchema.optional(),
  kavenegar: limitSchema.optional(),
  sms_http: limitSchema.optional(),
});

export const DEFAULT_RATE_LIMITS: Record<RateLimitedProvider, RateLimit> = {
  telegram: { per_second: 25, burst: 25 },
  bale: { per_second: 10, burst: 10 },
  rubika: { per_second: 5, burst: 5 },
  email: { per_second: 5, burst: 10 },
  plugin: { per_second: 5, burst: 5 },
  kavenegar: { per_second: 5, burst: 5 },
  sms_http: { per_second: 5, burst: 5 },
};
