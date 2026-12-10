// The knowledge gate's EVAL run (T-421, ADR-009 §5). The worker has no user, and a run needs one
// (it answers with its starter's access): the gate suite's owner starts it, so it is checked like
// any run they start (scope on the suite, `ai.chat.use` for `local_chat`) and audited as theirs.
import { randomUUID } from 'node:crypto';
import { loadAccess } from '@lavin/authz';
import type { ClientBase } from 'pg';
import { startRun } from './run-start.ts';

export async function startKnowledgeGateRun(
  tx: ClientBase,
  input: { tenantId: string; suiteKey: string },
) {
  const { rows } = await tx.query<{ id: string; owner_id: string; keycloak_sub: string }>(
    `SELECT s.id, s.owner_id, p.keycloak_sub
       FROM eval.suite s JOIN orgs.user_profile p ON p.id = s.owner_id
      WHERE s.tenant_id = $1 AND s.key = $2`,
    [input.tenantId, input.suiteKey],
  );
  const suite = rows[0];
  if (!suite) return { status: 404 as const, code: 'UNKNOWN_GATE_SUITE' };
  const principal = { kind: 'user' as const, subject: suite.keycloak_sub, groups: [] };
  const access = await loadAccess(tx, { ...principal, tenantId: input.tenantId });
  const actor = { access, actorId: suite.owner_id, correlationId: randomUUID() };
  return startRun(tx, actor, {
    suiteId: suite.id,
    target: { adapter: 'local_chat' },
    budget: {},
    knowledgeCandidates: true,
  });
}
