// Printed short links `<base>/l/<code>` (T-321): the API counts the click and names the target; this
// relay only passes its 302 on. Unknown codes are 404, a visitor over the limit gets 429, an API that
// is away or fails is 502; each with a Persian page (T-624).
import { NextResponse } from 'next/server';
import { upstreamFailurePage } from '../../../lib/failure-page.ts';
import { publicApi } from '../../../lib/public-api.ts';

const noStore = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export async function GET(request: Request, context: { params: Promise<{ code: string }> }) {
  const { code } = await context.params;
  // A nurture message's tracked link names its enrolment (T-514); nothing else is passed on.
  const nurture = new URL(request.url).searchParams.get('nurture');
  const query = nurture && UUID.test(nurture) ? `?nurture=${nurture}` : '';
  const upstream = await publicApi(`/marketing/links/${encodeURIComponent(code)}${query}`).catch(
    () => null,
  );
  const location = upstream?.status === 302 ? upstream.headers.get('location') : null;
  if (location && /^https?:\/\//u.test(location))
    return new NextResponse(null, { status: 302, headers: { ...noStore, location } });
  return upstreamFailurePage(upstream);
}
