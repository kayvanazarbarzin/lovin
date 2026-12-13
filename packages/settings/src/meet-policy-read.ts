// Reads the tenant's meeting room policy (kept apart from the definitions: values.ts imports the
// catalog, which imports them).
import {
  GUEST_LOBBY_KEY,
  MAX_MINUTES_CUSTOMER_KEY,
  MAX_MINUTES_INTERNAL_KEY,
  meetingMinutesSchema,
  RECORDING_DAYS_DEFAULT,
  RECORDING_DAYS_KEY,
  recordingDaysSchema,
  ROOM_POLICY_DEFAULT,
  type RoomPolicy,
} from './meet-policy.ts';
import { activeValues } from './values.ts';

type Database = Parameters<typeof activeValues>[0];

/** The active `meet.*` room policy; each unset or unreadable value falls back to its default. */
export async function readRoomPolicy(db: Database, tenantId: string): Promise<RoomPolicy> {
  const keys = [GUEST_LOBBY_KEY, MAX_MINUTES_INTERNAL_KEY, MAX_MINUTES_CUSTOMER_KEY];
  const values = await activeValues(db, tenantId, 'prod', keys);
  const lobby = values.get(GUEST_LOBBY_KEY)?.value;
  const minutes = (key: string, fallback: number) => {
    const parsed = meetingMinutesSchema.safeParse(values.get(key)?.value);
    return parsed.success ? parsed.data : fallback;
  };
  const { maxMinutes } = ROOM_POLICY_DEFAULT;
  return {
    guestLobby: typeof lobby === 'boolean' ? lobby : ROOM_POLICY_DEFAULT.guestLobby,
    maxMinutes: {
      internal: minutes(MAX_MINUTES_INTERNAL_KEY, maxMinutes.internal),
      customer: minutes(MAX_MINUTES_CUSTOMER_KEY, maxMinutes.customer),
    },
  };
}

/** Days a new meeting recording is kept (T-543), else the default. */
export async function readMeetingRecordingDays(db: Database, tenantId: string) {
  const values = await activeValues(db, tenantId, 'prod', [RECORDING_DAYS_KEY]);
  const parsed = recordingDaysSchema.safeParse(values.get(RECORDING_DAYS_KEY)?.value);
  return parsed.success ? parsed.data : RECORDING_DAYS_DEFAULT;
}
