'use server';
// BFF actions of the video editor (T-556): create a project (or one from a script draft, T-557),
// save it with If-Match (= version), queue a preview or final render and list renders. Only
// malformed ids are refused here; the API checks permission, unit scope,
// `feature.content.video_edit`, the timeline and the limits.
import type {
  Preset,
  RenderJob,
  Timeline,
  VideoProject,
} from '../../../../features/content/video-model.ts';
import { callApi, post, UUID, type Outcome } from '../../../../lib/api-call.ts';

const invalid = { ok: false, status: 400, code: 'VALIDATION_FAILED' } as const;

export async function createVideoProject(input: {
  business_unit_id: string;
  title: string;
  preset: Preset;
}): Promise<Outcome<VideoProject>> {
  if (!UUID.test(input.business_unit_id)) return invalid;
  return callApi('/video-projects', post(input));
}

export async function createFromScript(input: {
  draft_id: string;
  preset: Preset;
  image: { asset_id: string; version: number } | null;
}): Promise<Outcome<VideoProject>> {
  if (!UUID.test(input.draft_id)) return invalid;
  if (input.image && !UUID.test(input.image.asset_id)) return invalid;
  return callApi('/video-projects/from-script', post(input));
}

export async function saveVideoProject(input: {
  id: string;
  version: number;
  project: { title: string; preset: Preset; timeline: Timeline };
}): Promise<Outcome<VideoProject>> {
  if (!UUID.test(input.id) || !Number.isInteger(input.version)) return invalid;
  return callApi(`/video-projects/${input.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'if-match': `"${input.version}"` },
    body: JSON.stringify(input.project),
  });
}

export async function queueRender(
  id: string,
  kind: RenderJob['kind'],
): Promise<Outcome<RenderJob>> {
  if (!UUID.test(id)) return invalid;
  return callApi(`/video-projects/${id}/render-jobs`, post({ kind }));
}

export async function listRenders(id: string): Promise<Outcome<{ items: RenderJob[] }>> {
  if (!UUID.test(id)) return invalid;
  return callApi(`/video-projects/${id}/render-jobs`);
}
