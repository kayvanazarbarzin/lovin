// What happens after an inbound call ends (T-217, PRD CTI-005, E11.F5): a missed call becomes a
// callback task on `missed_call_board`; a call that waited in one of `complaint_queues` becomes a
// complaint case. The IVR digit for complaints routes to such a queue in the dialplan, so the
// queue name is the one flag the gateway needs to see.
import { z } from 'zod';

export const CALL_FOLLOW_UP_KEY = 'cti.follow_up';

export const callFollowUpSchema = z.strictObject({
  /** `task.board.key` of the team board that receives callback tasks. */
  missed_call_board: z.string().trim().min(1).max(100),
  /** PBX queue names whose calls are complaints. */
  complaint_queues: z.array(z.string().trim().min(1).max(100)).max(100),
});
export type CallFollowUp = z.infer<typeof callFollowUpSchema>;

export const CALL_FOLLOW_UP_DEFAULT: CallFollowUp = {
  missed_call_board: 'callcenter',
  complaint_queues: [],
};
