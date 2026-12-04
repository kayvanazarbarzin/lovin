// Tenant frequency cap for broadcasts (T-211, E10.F9): a contact receives at most `max_messages`
// broadcast messages within `period_days`; further recipients are suppressed (`frequency_cap`).
import { z } from 'zod';

export const BROADCAST_CAP_KEY = 'channels.broadcast_frequency_cap';
export const broadcastCapSchema = z.strictObject({
  max_messages: z.int().min(1).max(100),
  period_days: z.int().min(1).max(365),
});
export type BroadcastCap = z.infer<typeof broadcastCapSchema>;
export const BROADCAST_CAP_DEFAULT: BroadcastCap = { max_messages: 2, period_days: 7 };
