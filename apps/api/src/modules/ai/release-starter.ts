// `ai-release-starter` (T-407), run by apps/worker inbox-deduplicated: ai.release.changed.v1 → a
// release still `evaluating` without an engine instance starts BPM-AI-CHANGE-01 once (business key
// = release id) with the release as related record and its proposer as owner. The release row is
// locked, so a redelivery starts nothing twice.
import type { EventHandler } from '@lavin/events';
import { findRelease, RELEASE_CARD, RELEASE_CHANGED, RELEASE_PROCESS } from './release-repo.ts';

export interface ReleaseEngine {
  start(
    key: string,
    variables: Record<string, unknown>,
    businessKey?: string,
  ): Promise<{ id: string }>;
}

export function startReleaseProcess(engine: ReleaseEngine): EventHandler {
  return async (event, tx) => {
    if (event.event_type !== RELEASE_CHANGED) return;
    const id = String(event.payload['release_id']);
    const release = await findRelease(tx, { tenantId: event.tenant_id, id, lock: true });
    if (release?.status !== 'evaluating' || release.process_instance_id) return;
    const variables = {
      lavinRelatedType: RELEASE_CARD,
      lavinRelatedId: id,
      lavinOwnerId: release.proposed_by,
    };
    const instance = await engine.start(RELEASE_PROCESS, variables, id);
    // not a status change: no version bump, no event
    await tx.query('UPDATE aiml.prompt_release SET process_instance_id = $2 WHERE id = $1', [
      id,
      instance.id,
    ]);
  };
}
