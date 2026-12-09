// Canned replies of the unified inbox (T-209, PRD §Inbox): a tenant list an agent picks from in the
// composer. Plain text only; the agent still sends it as an ordinary reply.
import { z } from 'zod';
import { localizedLabel } from './labels.ts';

export const CANNED_REPLIES_KEY = 'inbox.canned_replies';

export const cannedRepliesSchema = z
  .array(
    z.strictObject({
      key: z.string().regex(/^[a-z0-9_]{1,40}$/),
      /** `{ fa, en? }` (T-352); the text is what the agent sends and stays as written. */
      title: localizedLabel(100, z.string().min(1).max(100)),
      text: z.string().min(1).max(4096),
    }),
  )
  .max(200)
  .refine(
    (items) => new Set(items.map((item) => item.key)).size === items.length,
    'canned reply keys must be unique',
  );
export type CannedReply = z.infer<typeof cannedRepliesSchema>[number];
