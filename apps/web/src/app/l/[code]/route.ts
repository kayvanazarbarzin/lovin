// Printed short links `<base>/l/<code>` (T-321): the API counts the click and names the target; this
// relay only passes its 302 on. Unknown codes are 404, a visitor over the limit gets 429.
import { NextResponse } from 'next/server';
import { publicApi } from '../../../lib/public-api.ts';

const noStore = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

export async function GET(_request: Request, context: { params: Promise<{ code: string }> }) {
  const { code } = await context.params;
  const upstream = await publicApi(`/marketing/links/${encodeURIComponent(code)}`).catch(
    () => null,
  );
  const location = upstream?.status === 302 ? upstream.headers.get('location') : null;
  if (location && /^https?:\/\//u.test(location))
    return new NextResponse(null, { status: 302, headers: { ...noStore, location } });
  const status = upstream?.status === 429 ? 429 : upstream ? 404 : 502;
  return new NextResponse(null, { status, headers: noStore });
}
