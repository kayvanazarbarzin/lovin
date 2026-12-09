// Publication time of BPM-CONTENT-01 (PRD MKT-004/MKT-005, T-323). The schedule step and the publish
// step's calendar moves carry `form_data.publish_at` (a future ISO instant). A move whose current or
// new time is inside the tenant's freeze window (`content.schedule_freeze_hours`, owner rule
// 2026-12-09) must go back to brand/legal approval (`reapproval`) instead of `rescheduled`.
import type { Queryable } from '@lavin/events';
import { readScheduleFreezeHours } from '@lavin/settings';
import { z } from 'zod';

const HOUR = 3_600_000;
const instant = z.iso.datetime({ offset: true });

/** Outcomes that set the review's publication time. */
export const DATED_OUTCOMES: ReadonlySet<string> = new Set([
  'scheduled',
  'rescheduled',
  'reapproval',
]);

/** `form_data.publish_at` as a date, or null when missing or not an ISO instant. */
export function publishAtOf(formData: Record<string, unknown>): Date | null {
  const parsed = instant.safeParse(formData['publish_at']);
  return parsed.success ? new Date(parsed.data) : null;
}

/** True when any of the times falls before now + the freeze window (never for a 0 window). */
export async function insideFreeze(
  db: Queryable,
  tenantId: string,
  times: (Date | null)[],
  now = new Date(),
) {
  const hours = await readScheduleFreezeHours(db, tenantId);
  if (hours === 0) return false;
  const edge = now.getTime() + hours * HOUR;
  return times.some((time) => time !== null && time.getTime() < edge);
}
