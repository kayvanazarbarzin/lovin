'use server';
// BFF action of the cover editor (T-519): queues a cover job. The API checks permission, unit
// scope, the feature flag and the input; this action only refuses a malformed id.
import type { CoverInput, CoverJob } from '../../../../features/content/cover-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

export async function createCover(input: CoverInput): Promise<Outcome<CoverJob>> {
  if (!UUID.test(input.template_id) || !UUID.test(input.background_asset_id))
    return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  return callApi('/content/covers', post(input));
}
