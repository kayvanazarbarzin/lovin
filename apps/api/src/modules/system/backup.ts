// The backup part of GET /admin/system (T-413): whether backups are on, the target folder, and per
// kind (PostgreSQL base backups, file snapshots) the newest run and the newest success from the
// backup agent's log `logs.backup_run`. Error texts stay in the log (they may name host paths).
import { readBackupSettings } from '@lavin/settings';
import type { Pool } from 'pg';
import { z } from 'zod';

const KINDS = ['database', 'files'] as const;

export const backupView = z.object({
  enabled: z.boolean(),
  target: z.string(),
  kinds: z.array(
    z.object({
      kind: z.enum(KINDS),
      last_success_at: z.iso.datetime().nullable(),
      last_run: z
        .object({
          status: z.enum(['running', 'succeeded', 'failed']),
          type: z.enum(['full', 'incr', 'snapshot']),
          started_at: z.iso.datetime(),
          finished_at: z.iso.datetime().nullable(),
        })
        .nullable(),
    }),
  ),
});

interface Row {
  kind: (typeof KINDS)[number];
  status: 'running' | 'succeeded' | 'failed' | null;
  backup_type: 'full' | 'incr' | 'snapshot' | null;
  started_at: Date | null;
  finished_at: Date | null;
  last_success_at: Date | null;
}

export async function backupStatus(pool: Pool): Promise<z.infer<typeof backupView>> {
  const settings = await readBackupSettings(pool);
  const { rows } = await pool.query<Row>(
    `SELECT k.kind, last.status, last.backup_type, last.started_at, last.finished_at,
            (SELECT max(finished_at) FROM logs.backup_run s
              WHERE s.kind = k.kind AND s.status = 'succeeded') AS last_success_at
       FROM unnest($1::text[]) AS k (kind)
       LEFT JOIN LATERAL (SELECT status, backup_type, started_at, finished_at FROM logs.backup_run r
                           WHERE r.kind = k.kind ORDER BY started_at DESC LIMIT 1) last ON true`,
    [KINDS],
  );
  const iso = (at: Date | null) => at?.toISOString() ?? null;
  return {
    enabled: settings.schedule.enabled,
    target: settings.target,
    kinds: rows.map((row) => ({
      kind: row.kind,
      last_success_at: iso(row.last_success_at),
      last_run:
        row.status && row.backup_type && row.started_at
          ? {
              status: row.status,
              type: row.backup_type,
              started_at: row.started_at.toISOString(),
              finished_at: iso(row.finished_at),
            }
          : null,
    })),
  };
}
