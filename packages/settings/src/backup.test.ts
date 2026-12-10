import { describe, expect, it } from 'vitest';
import { backupScheduleSchema, backupTargetSchema } from './backup.ts';
import { valueSchema } from './catalog.ts';
import { CATALOG } from './index.ts';

describe('backup settings (T-413)', () => {
  it('a target is a folder under the backup root, never outside it', () => {
    for (const ok of ['lavin', 'nas/lavin-prod', 'site_1/db.backups'])
      expect(backupTargetSchema.safeParse(ok).success).toBe(true);
    for (const bad of ['/etc', '../up', 'a/../../b', '.hidden', 'a//b', 'a/', '', 'a b', 'a\\b'])
      expect(backupTargetSchema.safeParse(bad).success).toBe(false);
  });
  it('the catalog validates the backup keys with their schemas', () => {
    const schedule = CATALOG.find((definition) => definition.key === 'ops.backup_schedule');
    expect(schedule?.sensitivity).toBe('critical');
    if (!schedule) return;
    expect(valueSchema(schedule).safeParse({ enabled: true, interval_minutes: 0 }).success).toBe(
      false,
    );
    expect(backupScheduleSchema.safeParse(schedule.defaultValue).data).toEqual({
      enabled: false,
      interval_minutes: 1440,
      full_every: 7,
    });
  });
});
