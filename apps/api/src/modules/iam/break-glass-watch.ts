// Break-glass sign-ins (T-563, PRD AT-02): the worker reads Keycloak's LOGIN and LOGIN_ERROR events
// of the break-glass account (`orgs.tenant.break_glass_sub`) through lavin-admin-api and writes one
// audit row per event, keyed by Keycloak's event id. The ops gauge counts the rows of the last
// minutes and the alert rule LavinBreakGlassSignIn mails `ops.alert_contact`. A run starts at the
// newest recorded event (a day back before the first one); Keycloak keeps events 90 days.
import { randomUUID } from 'node:crypto';
import { SIGN_IN_PAGE } from '@lavin/http';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { writeAudit, type AuditEntry } from '../audit/index.ts';
import type { DirectorySyncDeps } from './sync.ts';

export const BREAK_GLASS_SIGN_IN = 'auth.break_glass.sign_in';
const ENTITY = 'keycloak_event';
const FIRST_LOOK_BACK_MS = 24 * 3_600_000;
// A password flood can hold thousands of failures: a run records the newest 1000 and alerts anyway.
const MAX_PAGES = 10;

const signInEvent = z.object({
  id: z.string().min(1).max(64),
  time: z.number().int().nonnegative(),
  type: z.enum(['LOGIN', 'LOGIN_ERROR']),
  clientId: z.string().max(255).optional(),
  ipAddress: z.string().max(64).optional(),
  error: z.string().max(255).optional(),
});
export type SignInEvent = z.infer<typeof signInEvent>;

/** Records the break-glass account's sign-ins Keycloak has and the audit log has not; returns how many. */
export async function watchBreakGlass(deps: DirectorySyncDeps, now = Date.now()): Promise<number> {
  const subject = await breakGlassSubject(deps.pool, deps.tenantId);
  if (!subject) return 0;
  const since = signInStart(await newestRecorded(deps.pool, deps.tenantId), now);
  const events = await readEvents(deps, subject, since);
  if (events.length === 0) return 0;
  return transaction(deps.pool, (tx) => recordNew(tx, deps.tenantId, events));
}

/** Where a run starts: the newest recorded event, else a day back. */
export function signInStart(newestRecorded: number | null, now: number): number {
  return newestRecorded ?? now - FIRST_LOOK_BACK_MS;
}

/** The audit row of one Keycloak event; only codes, the time and the address, never free text. */
export function signInAudit(tenantId: string, event: SignInEvent): AuditEntry {
  return {
    tenant_id: tenantId,
    actor_type: 'system',
    actor_id: 'break-glass-watch',
    action: BREAK_GLASS_SIGN_IN,
    entity_type: ENTITY,
    entity_id: event.id,
    outcome: event.type === 'LOGIN' ? 'success' : 'error',
    changes: {
      event_type: event.type.toLowerCase(),
      client_id: event.clientId ?? null,
      keycloak_error: event.error ?? null,
      event_time: event.time,
      sign_in_ip: event.ipAddress ?? null,
    },
    correlation_id: randomUUID(),
  };
}

/** What the alert counts: sign-ins and failed ones recorded in the last 15 minutes. */
export async function recentBreakGlassSignIns(pool: Pool, tenantId: string) {
  const { rows } = await pool.query<{ outcome: string; signins: number }>(
    `SELECT outcome, count(*)::int AS signins FROM logs.audit_event
      WHERE tenant_id = $1 AND occurred_at > now() - interval '15 minutes' AND action = $2
      GROUP BY outcome`,
    [tenantId, BREAK_GLASS_SIGN_IN],
  );
  const count = (outcome: string) => rows.find((row) => row.outcome === outcome)?.signins ?? 0;
  return { success: count('success'), error: count('error') };
}

async function breakGlassSubject(pool: Pool, tenantId: string) {
  const { rows } = await pool.query<{ sub: string | null }>(
    'SELECT break_glass_sub AS sub FROM orgs.tenant WHERE id = $1',
    [tenantId],
  );
  return rows[0]?.sub ?? null;
}

async function newestRecorded(pool: Pool, tenantId: string) {
  const { rows } = await pool.query<{ newest: string | null }>(
    `SELECT max((changes->>'event_time')::bigint)::text AS newest FROM logs.audit_event
      WHERE tenant_id = $1 AND entity_type = $2 AND action = $3`,
    [tenantId, ENTITY, BREAK_GLASS_SIGN_IN],
  );
  const newest = rows[0]?.newest;
  return newest ? Number(newest) : null;
}

/** Keycloak lists newest first and filters by day; the result is oldest first, from `since`. */
async function readEvents(deps: DirectorySyncDeps, subject: string, since: number) {
  const dateFrom = new Date(since).toISOString().slice(0, 10);
  const events = new Map<string, SignInEvent>();
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = z
      .array(signInEvent)
      .parse(await deps.directory.signInEvents(subject, dateFrom, page * SIGN_IN_PAGE));
    for (const event of batch) if (event.time >= since) events.set(event.id, event);
    if (batch.length < SIGN_IN_PAGE) break;
  }
  return [...events.values()].sort((a, b) => a.time - b.time);
}

async function recordNew(tx: PoolClient, tenantId: string, events: SignInEvent[]) {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `break-glass-watch:${tenantId}`,
  ]);
  const { rows } = await tx.query<{ id: string }>(
    `SELECT entity_id AS id FROM logs.audit_event
      WHERE tenant_id = $1 AND entity_type = $2 AND entity_id = ANY($3::text[])`,
    [tenantId, ENTITY, events.map((event) => event.id)],
  );
  const known = new Set(rows.map((row) => row.id));
  const fresh = events.filter((event) => !known.has(event.id));
  for (const event of fresh) await writeAudit(tx, signInAudit(tenantId, event));
  return fresh.length;
}
