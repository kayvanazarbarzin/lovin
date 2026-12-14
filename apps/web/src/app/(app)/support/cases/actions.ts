'use server';
// BFF action of the case page (T-550). The API decides permission, scope, the version check
// (412 VERSION_CONFLICT) and whether the case may still be closed; this checks the shape and
// forwards with the session.
import { validResolution, type Case } from '../../../../features/support/case-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

export async function closeCase(input: {
  id: string;
  version: number;
  resolution: string;
}): Promise<Outcome<Case>> {
  const resolution = validResolution(input.resolution);
  const versionOk = Number.isSafeInteger(input.version) && input.version > 0;
  if (!UUID.test(input.id) || !versionOk || !resolution)
    return { ok: false, status: 400, code: 'VALIDATION_FAILED' };
  return callApi(`/cases/${input.id}/close`, post({ expected_version: input.version, resolution }));
}
