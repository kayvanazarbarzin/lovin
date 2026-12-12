// Steps of a nurture program version (T-514, MKT-011): wait N hours; send a message on a channel
// account (the text may hold `{{link}}`, replaced by the step's short link tracked per enrolment);
// branch on an event of the contact since enrolment (link clicked, form submitted, deal won) to
// `then` when it happened, else — once `within_hours` have passed — to `else`; exit. Branches only
// jump forward (a target equal to the number of steps ends the program), so a step runs at most
// once per enrolment.
import { z } from 'zod';

export const CHANNELS = ['email', 'bale', 'telegram', 'rubika'] as const;
export const SIGNALS = ['link_clicked', 'form_submitted', 'deal_won'] as const;
export type Signal = (typeof SIGNALS)[number];

const hours = z.int().min(1).max(8760);
export const step = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('wait'), hours }),
  z.strictObject({
    type: z.literal('send'),
    channel: z.enum(CHANNELS),
    account_id: z.guid(),
    subject: z.string().trim().min(1).max(200).optional(),
    text: z.string().trim().min(1).max(4000),
    link_code: z
      .string()
      .regex(/^[0-9A-Za-z]{8}$/u)
      .optional(),
    // Other channels the contact may prefer (T-515): the first one their consent prefers wins.
    alternatives: z
      .array(z.strictObject({ channel: z.enum(CHANNELS), account_id: z.guid() }))
      .max(3)
      .optional(),
  }),
  z.strictObject({
    type: z.literal('branch'),
    event: z.enum(SIGNALS),
    within_hours: hours,
    then: z.int().min(1),
    else: z.int().min(1),
  }),
  z.strictObject({ type: z.literal('exit') }),
]);
export type Step = z.infer<typeof step>;

export const steps = z
  .array(step)
  .min(1)
  .max(50)
  .superRefine((list, context) => {
    list.forEach((item, index) => {
      if (item.type !== 'branch') return;
      for (const target of [item.then, item.else])
        if (target <= index || target > list.length)
          context.addIssue({
            code: 'custom',
            message: 'a branch jumps forward, at most to the end',
            path: [index, 'then'],
          });
    });
  });

const HOUR_MS = 3_600_000;
export const after = (start: Date, count: number) => new Date(start.getTime() + count * HOUR_MS);

/** The text of a send step for one enrolment (`{{link}}` → its tracked short link). */
export function messageText(input: {
  step: Step & { type: 'send' };
  base: string;
  enrollmentId: string;
}) {
  const { step: send } = input;
  if (!send.link_code) return send.text;
  const link = `${input.base}/l/${send.link_code}?nurture=${input.enrollmentId}`;
  return send.text.includes('{{link}}')
    ? send.text.replaceAll('{{link}}', link)
    : `${send.text}\n${link}`;
}
