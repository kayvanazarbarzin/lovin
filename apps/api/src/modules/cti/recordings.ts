// Call recording links (T-218, ADR-005 §CTI 6, AT-18). `POST /cti/recordings/{id}/url` checks
// cti.recording.view (and cti.recording.download for `attachment`) on the call's agent scope; an
// explicit deny removes the permission, so a denied, out-of-scope or unknown id is the same audited
// 404. A permitted caller gets a one-time link valid for 5 minutes; only the token's hash is
// stored. The public link decrypts the sealed copy and works once: the row is marked used in the
// transaction that serves it, so a failed read does not spend the link.
import { createHash, randomBytes } from 'node:crypto';
import { MAX_URL_SECONDS, openFile, type ObjectStore } from '@lavin/files';
import { scopeFilter, type Access } from '@lavin/authz';
import type { Kek } from '@lavin/settings';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { sendDenied } from '../../deny.ts';
import { sendProblem } from '../../problem.ts';
import { writeAudit, type AuditStore } from '../audit/index.ts';

export interface RecordingDeps {
  pool: Pool;
  audit: AuditStore;
  kek: Kek;
  store: ObjectStore | null;
}

const PUBLIC_PATH = '/public/cti/recordings/';
const tokenHash = (token: string) => createHash('sha256').update(token).digest();

async function findRecording(
  pool: Pool,
  access: Access,
  input: { id: string; permission: string },
) {
  const scope = scopeFilter(access, input.permission, {
    columns: { tenant: 'c.tenant_id', assignee: 'c.agent_user_id', owner: 'c.agent_user_id' },
    firstParameter: 2,
  });
  const { rows } = await pool.query<{ id: string; storage: 'pbx' | 'object_store' }>(
    `SELECT r.id, r.storage FROM call.recording r JOIN call.call c ON c.id = r.call_id
      WHERE r.id = $1 AND r.deleted_at IS NULL AND r.retain_until > now() AND ${scope.text}`,
    [input.id, ...scope.values],
  );
  return rows[0] ?? null;
}

interface Issue {
  access: Access;
  recordingId: string;
  disposition: 'inline' | 'attachment';
  actor: { id: string; type: 'user' | 'service'; correlationId: string };
}

async function issueLink(tx: PoolClient, issue: Issue) {
  const token = randomBytes(32).toString('base64url');
  const { rows } = await tx.query<{ expires_at: Date }>(
    `INSERT INTO call.recording_grant
       (tenant_id, recording_id, token_hash, issued_to, disposition, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6)) RETURNING expires_at`,
    [
      issue.access.tenantId,
      issue.recordingId,
      tokenHash(token),
      issue.actor.id,
      issue.disposition,
      MAX_URL_SECONDS,
    ],
  );
  await writeAudit(tx, {
    tenant_id: issue.access.tenantId,
    actor_type: issue.actor.type,
    actor_id: issue.actor.id,
    action: 'cti.recording.link_issued',
    entity_type: 'cti.recording',
    entity_id: issue.recordingId,
    changes: { disposition: issue.disposition },
    outcome: 'success',
    correlation_id: issue.actor.correlationId,
  });
  const expires = rows[0]?.expires_at;
  if (!expires) throw new Error('recording grant not stored');
  return { url: `/api/v1${PUBLIC_PATH}${token}`, expires_at: expires.toISOString() };
}

function issueRoute(app: Parameters<FastifyPluginAsyncZod>[0], deps: RecordingDeps) {
  const schema = {
    tags: ['cti'],
    params: z.object({ id: z.guid() }),
    body: z.object({ disposition: z.enum(['inline', 'attachment']).default('inline') }).nullish(),
    response: { 200: z.object({ url: z.string(), expires_at: z.string() }) },
  };
  // Checked in the handler, not by the guard: a missing or denied permission must look exactly
  // like an id outside the caller's scope (404), never a 403 that confirms the recording exists.
  const config = { permission: 'authenticated' as const };
  app.post('/cti/recordings/:id/url', { config, schema }, async (request, reply) => {
    const access = request.access;
    if (!access || !request.principal) throw new Error('authentication hook did not run');
    const disposition = request.body?.disposition ?? 'inline';
    const permissions = ['cti.recording.view'];
    if (disposition === 'attachment') permissions.push('cti.recording.download');
    let found: Awaited<ReturnType<typeof findRecording>> = null;
    for (const permission of permissions) {
      found = await findRecording(deps.pool, access, { id: request.params.id, permission });
      if (!found)
        return sendDenied(deps.audit, request, reply, { status: 404, action: permission });
    }
    if (!found) throw new Error('no permission checked');
    if (found.storage !== 'object_store')
      return sendProblem(request, reply, { status: 409, code: 'RECORDING_NOT_READY' });
    if (!deps.store)
      return sendProblem(request, reply, { status: 503, code: 'STORAGE_NOT_CONFIGURED' });
    const principal = request.principal;
    const actor = {
      id: access.userId ?? principal.clientId ?? principal.subject,
      type: principal.kind,
      correlationId: request.id,
    };
    reply.header('cache-control', 'no-store');
    return transaction(deps.pool, (tx) =>
      issueLink(tx, { access, recordingId: found.id, disposition, actor }),
    );
  });
}

interface UsedGrant {
  tenant_id: string;
  recording_id: string;
  issued_to: string;
  disposition: 'inline' | 'attachment';
  locator: string;
  kek_id: string;
  wrapped_dek: Buffer;
}

async function useLink(tx: PoolClient, deps: RecordingDeps, input: { token: string; id: string }) {
  const { rows } = await tx.query<UsedGrant>(
    `UPDATE call.recording_grant g SET used_at = now()
       FROM call.recording r
      WHERE g.token_hash = $1 AND g.used_at IS NULL AND g.expires_at > now()
        AND r.id = g.recording_id AND r.deleted_at IS NULL AND r.storage = 'object_store'
      RETURNING g.tenant_id, g.recording_id, g.issued_to, g.disposition, r.locator, r.kek_id,
                r.wrapped_dek`,
    [tokenHash(input.token)],
  );
  const grant = rows[0];
  if (!grant || !deps.store) return null;
  const body = await deps.store.get(grant.locator);
  const sealed = { body, wrappedKey: grant.wrapped_dek, kekId: grant.kek_id };
  const audio = openFile(deps.kek, sealed, grant.locator);
  await writeAudit(tx, {
    tenant_id: grant.tenant_id,
    actor_type: 'system',
    actor_id: 'recording-link',
    action: 'cti.recording.link_used',
    entity_type: 'cti.recording',
    entity_id: grant.recording_id,
    changes: { disposition: grant.disposition, issued_to: grant.issued_to },
    outcome: 'success',
    correlation_id: input.id,
  });
  return { audio, grant };
}

/** Per-process limit of public link requests per client address (60 a minute). */
function rateLimiter() {
  const counts = new Map<string, number>();
  let minute = 0;
  return (address: string) => {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== minute) {
      minute = now;
      counts.clear();
    }
    const requests = (counts.get(address) ?? 0) + 1;
    if (requests > 60 || (!counts.has(address) && counts.size >= 10_000)) return false;
    counts.set(address, requests);
    return true;
  };
}

function downloadRoute(app: Parameters<FastifyPluginAsyncZod>[0], deps: RecordingDeps) {
  const admit = rateLimiter();
  const schema = { tags: ['cti'], security: [], params: z.object({ token: z.string().max(128) }) };
  const config = { permission: 'public' as const };
  app.get(`${PUBLIC_PATH}:token`, { config, schema }, async (request, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    if (!admit(request.ip))
      return sendProblem(request, reply, { status: 429, code: 'RATE_LIMITED' });
    const input = { token: request.params.token, id: request.id };
    const used = await transaction(deps.pool, (tx) => useLink(tx, deps, input));
    if (!used) return sendProblem(request, reply, { status: 404, code: 'NOT_FOUND' });
    const name = `recording-${used.grant.recording_id}.wav`;
    return reply
      .type('audio/wav')
      .header('content-disposition', `${used.grant.disposition}; filename="${name}"`)
      .send(used.audio);
  });
}

export function recordingRoutes(deps: RecordingDeps): FastifyPluginAsyncZod {
  return async (app) => {
    issueRoute(app, deps);
    downloadRoute(app, deps);
  };
}
