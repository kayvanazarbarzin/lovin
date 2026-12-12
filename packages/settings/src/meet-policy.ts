// Meeting room policy (T-526, PRD §13 «ویدئوکنفرانس: room policy»): per meeting type — internal
// (users only) or customer (with an invited customer) — the longest meeting, and whether invited
// customers wait in the Jitsi lobby until a moderator admits them. A meeting keeps the lobby rule
// it was created with.
import { z } from 'zod';
import type { SettingDefinition } from './definition.ts';

export const GUEST_LOBBY_KEY = 'meet.guest_lobby';
export const MAX_MINUTES_INTERNAL_KEY = 'meet.max_minutes_internal';
export const MAX_MINUTES_CUSTOMER_KEY = 'meet.max_minutes_customer';

/** 15 minutes to a day (a meeting never lasts longer than 24 hours). */
export const meetingMinutesSchema = z.int().min(15).max(1440);

export interface RoomPolicy {
  guestLobby: boolean;
  maxMinutes: { internal: number; customer: number };
}

export const ROOM_POLICY_DEFAULT: RoomPolicy = {
  guestLobby: true,
  maxMinutes: { internal: 480, customer: 120 },
};

const policySetting = {
  valueType: 'int',
  scope: 'tenant',
  sensitivity: 'normal',
  requiresRestart: false,
  requiredPermission: 'admin.settings.change',
} as const;

export const ROOM_POLICY_DEFINITIONS: SettingDefinition[] = [
  {
    ...policySetting,
    key: GUEST_LOBBY_KEY,
    valueType: 'bool',
    defaultValue: ROOM_POLICY_DEFAULT.guestLobby,
    labelFa: 'اتاق انتظار برای مشتری مهمان در جلسه‌های آنلاین',
  },
  {
    ...policySetting,
    key: MAX_MINUTES_INTERNAL_KEY,
    defaultValue: ROOM_POLICY_DEFAULT.maxMinutes.internal,
    labelFa: 'بیشترین مدت جلسهٔ آنلاین داخلی (دقیقه)',
  },
  {
    ...policySetting,
    key: MAX_MINUTES_CUSTOMER_KEY,
    defaultValue: ROOM_POLICY_DEFAULT.maxMinutes.customer,
    labelFa: 'بیشترین مدت جلسهٔ آنلاین با مشتری (دقیقه)',
  },
];
