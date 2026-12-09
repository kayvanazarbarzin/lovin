'use server';
// BFF actions of draft renders (T-317): queue a render of the current version with a template (the
// worker draws it) and sign one stored file for download.
import type { Render } from '../../../../features/content/template-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

export async function requestRender(draftId: string, templateId: string): Promise<Outcome<Render>> {
  if (!UUID.test(draftId) || !UUID.test(templateId)) return invalid;
  return callApi(`/drafts/${draftId}/renders`, post({ template_id: templateId }));
}

export async function renderFileUrl(
  renderId: string,
  number: number,
): Promise<Outcome<{ url: string; expires_at: string }>> {
  if (!UUID.test(renderId) || !Number.isSafeInteger(number) || number < 1) return invalid;
  return callApi(`/renders/${renderId}/files/${number}/url`);
}
