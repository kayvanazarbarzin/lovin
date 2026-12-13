// Subtitle download relay (T-518): `?format=srt|vtt` of a transcript, fetched from the API with the
// session's token. The API decides access and refuses unreviewed AI output (409); its answer and
// file name pass through unchanged.
import { refuse } from '../../../../../../lib/http.ts';
import { apiFetch, currentSession } from '../../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const format = new URL(request.url).searchParams.get('format') === 'srt' ? 'srt' : 'vtt';
  if (!UUID.test(id)) return refuse(400);
  const session = await currentSession();
  if (!session) return refuse(403);
  const upstream = await apiFetch(session, `/transcripts/${id}/subtitles?format=${format}`);
  const headers = new Headers({ 'cache-control': 'no-store' });
  for (const name of ['content-type', 'content-disposition']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}
