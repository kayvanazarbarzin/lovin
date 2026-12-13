// KEK rotation (T-417 drill): one transaction re-wraps every secret (conf.secret_ref) and every
// sealed recording key (call.recording, meet.recording since T-543) from the current KEK to a new
// one, and records the change in each tenant's audit trail. Operator steps: docs/ops/runbooks
// (stop API, worker and gateways first; start them with LAVIN_KEK_FILE pointing at the new key;
// keep the old key as long as backups taken before the rotation are kept).
import { randomUUID } from 'node:crypto';
import { rewrapSecrets, type Kek } from '@lavin/settings';
import type { Pool } from 'pg';
import { transaction } from './db.ts';
import { writeAudit } from './modules/audit/index.ts';
import { rewrapRecordings } from './modules/cti/index.ts';
import { rewrapMeetingRecordings } from './modules/meetings/index.ts';

export async function rotateKek(pool: Pool, from: Kek, to: Kek) {
  return transaction(pool, async (tx) => {
    const secrets = await rewrapSecrets(tx, from, to);
    const recordings = await rewrapRecordings(tx, from, to);
    const meetingRecordings = await rewrapMeetingRecordings(tx, from, to);
    const { rows } = await tx.query<{ id: string }>('SELECT id FROM orgs.tenant');
    const correlation = randomUUID();
    for (const tenant of rows) {
      await writeAudit(tx, {
        tenant_id: tenant.id,
        actor_type: 'system',
        actor_id: 'kek-rotation',
        action: 'admin.kek.rotated',
        entity_type: 'kek',
        entity_id: to.id,
        outcome: 'success',
        changes: { from: from.id, to: to.id, secrets, recordings, meeting_recordings: meetingRecordings },
        correlation_id: correlation,
      });
    }
    return { secrets, recordings, meetingRecordings };
  });
}
