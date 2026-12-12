// `/sitemap.xml` (T-513, MKT-010): the API builds the installation's sitemap of public landing
// pages (or, above 50 000 addresses, its index and `?page=N` parts); this relay only passes it on.
import { NextResponse } from 'next/server';
import { publicApi } from '../../lib/public-api.ts';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const page = new URL(request.url).searchParams.get('page');
  const query = page && /^\d{1,5}$/u.test(page) ? `?page=${page}` : '';
  const upstream = await publicApi(`/marketing/sitemap.xml${query}`).catch(() => null);
  if (!upstream?.ok)
    return new NextResponse(null, { status: upstream?.status === 429 ? 429 : 404 });
  return new NextResponse(await upstream.text(), {
    headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'no-store' },
  });
}
