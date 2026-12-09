// Per-user channel preferences (T-122). A missing row means the channel default: in-app and email
// on, Bale off (it needs the user's Bale chat id first).
import type { ClientBase, Pool } from 'pg';
import { z } from 'zod';

export const CHANNELS = ['in_app', 'email', 'bale'] as const;
export type NotificationChannel = (typeof CHANNELS)[number];
const DEFAULTS: Record<NotificationChannel, boolean> = { in_app: true, email: true, bale: false };

export const preferenceSchema = z.object({
  channel: z.enum(CHANNELS),
  enabled: z.boolean(),
  /** Bale chat id; only for `bale`. */
  address: z
    .string()
    .regex(/^-?\d{1,20}$/)
    .nullable(),
});
export type Preference = z.infer<typeof preferenceSchema>;

export interface Recipient {
  userId: string;
  email: string | null;
  baleChatId: string | null;
  /** The user's own UI language (T-342); null = the tenant default. */
  uiLocale: string | null;
  channels: Record<NotificationChannel, boolean>;
}

type Database = Pick<ClientBase, 'query'>;

interface PreferenceRow {
  channel: NotificationChannel;
  enabled: boolean;
  address: string | null;
}

function merged(rows: PreferenceRow[]): Preference[] {
  return CHANNELS.map((channel) => {
    const row = rows.find((candidate) => candidate.channel === channel);
    return { channel, enabled: row?.enabled ?? DEFAULTS[channel], address: row?.address ?? null };
  });
}

export async function readPreferences(db: Database, userId: string): Promise<Preference[]> {
  const { rows } = await db.query<PreferenceRow>(
    'SELECT channel, enabled, address FROM chnl.notification_preference WHERE user_id = $1',
    [userId],
  );
  return merged(rows);
}

export async function writePreferences(
  pool: Pool,
  owner: { tenantId: string; userId: string },
  preferences: Preference[],
): Promise<Preference[]> {
  await pool.query(
    `INSERT INTO chnl.notification_preference (tenant_id, user_id, channel, enabled, address)
     SELECT $1, $2, p.channel, p.enabled, p.address
       FROM jsonb_to_recordset($3::jsonb) AS p(channel text, enabled boolean, address text)
     ON CONFLICT (user_id, channel) DO UPDATE
       SET enabled = excluded.enabled, address = excluded.address, updated_at = now()`,
    [owner.tenantId, owner.userId, JSON.stringify(preferences)],
  );
  return readPreferences(pool, owner.userId);
}

/** Who a request reaches: members of a directory group, or listed users (e.g. mentions). */
export type Audience = { group: string } | { userIds: string[] };

/** Active users of the audience (token group name, e.g. lavin-support-supervisors, or ids). */
export async function recipientsOf(
  db: Database,
  tenantId: string,
  audience: Audience,
): Promise<Recipient[]> {
  const byGroup = 'group' in audience;
  const { rows } = await db.query<{
    id: string;
    email: string | null;
    ui_locale: string | null;
    preferences: PreferenceRow[];
  }>(
    `SELECT p.id, p.email, p.ui_locale,
            coalesce(jsonb_agg(jsonb_build_object('channel', n.channel, 'enabled', n.enabled,
              'address', n.address)) FILTER (WHERE n.channel IS NOT NULL), '[]') AS preferences
       FROM orgs.user_profile p
       LEFT JOIN chnl.notification_preference n ON n.user_id = p.id
      WHERE p.tenant_id = $1 AND p.status = 'active' AND p.directory_active
        AND ${byGroup ? '$2 = ANY (p.directory_groups)' : 'p.id = ANY ($2::uuid[])'}
      GROUP BY p.id ORDER BY p.id`,
    [tenantId, byGroup ? audience.group : audience.userIds],
  );
  return rows.map((row) => {
    const preferences = merged(row.preferences);
    const of = (channel: NotificationChannel) =>
      preferences.find((preference) => preference.channel === channel);
    return {
      userId: row.id,
      email: row.email,
      baleChatId: of('bale')?.address ?? null,
      uiLocale: row.ui_locale,
      channels: {
        in_app: !!of('in_app')?.enabled,
        email: !!of('email')?.enabled,
        bale: !!of('bale')?.enabled,
      },
    };
  });
}
