// One call recording for staff (T-571). With the session, the API checks cti.recording.view (and
// cti.recording.download for `?download=1`) on the call's agent scope and issues a one-time link
// (audited); the BFF opens that link through the API's public route with the visitor's address
// (rate limited per visitor) and passes the WAV through. 404, 409 (not copied from the PBX yet) and
// 503 (no file storage) come back as they are, so the player can say why; the link never reaches
// the browser.
import { recordingToken } from '../../../../../features/cti/recording-model.ts';
import type { Session } from '../../../../../lib/auth/store.ts';
import { post, UUID } from '../../../../../lib/api-call.ts';
import { publicApi } from '../../../../../lib/public-api.ts';
import { apiFetch, currentSession } from '../../../../../lib/session.ts';

type Disposition = 'inline' | 'attachment';
const PASSED_ON = new Set([404, 409, 503]);

async function oneTimeLink(session: Session, id: string, disposition: Disposition) {
  const response = await apiFetch(session, `/cti/recordings/${id}/url`, post({ disposition }));
  if (!response.ok) return { status: PASSED_ON.has(response.status) ? response.status : 502 };
  const token = recordingToken(((await response.json()) as { url: string }).url);
  return token ? { token } : { status: 502 };
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!UUID.test(id)) return new Response(null, { status: 404 });
  const session = await currentSession();
  if (!session) return new Response(null, { status: 401 });
  const disposition: Disposition =
    new URL(request.url).searchParams.get('download') === '1' ? 'attachment' : 'inline';
  const link = await oneTimeLink(session, id, disposition);
  if (!('token' in link)) return new Response(null, { status: link.status });
  const file = await publicApi(`/cti/recordings/${link.token}`).catch(() => null);
  if (!file?.ok || !file.body)
    return new Response(null, { status: file?.status === 429 ? 429 : 502 });
  const headers = new Headers({
    'content-type': 'audio/wav',
    'content-disposition': `${disposition}; filename="call-recording-${id}.wav"`,
    'cache-control': 'no-store',
  });
  const length = file.headers.get('content-length');
  if (length) headers.set('content-length', length);
  return new Response(file.body, { headers });
}
