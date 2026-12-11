// The customer's page of a quote or contract link (T-542): no sign-in. The PDF opens from here
// and "I accept" records the acceptance once. An expired, superseded or used link says so. The
// link's status is read once per page view (the API records that view).
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { AcceptDocument } from '../../../features/crm/AcceptDocument.tsx';
import { isLinkToken } from '../../../features/crm/document-model.ts';
import { getT } from '../../../lib/locale.ts';
import { publicApi } from '../../../lib/public-api.ts';

export const dynamic = 'force-dynamic';

interface Props {
  params: Promise<{ token: string }>;
}

const linkStatus = cache(async (token: string) => {
  if (!isLinkToken(token)) return 404;
  const response = await publicApi(`/sales/documents/${token}`).catch(() => null);
  // Not awaited: Next's fetch tees the body for request dedupe, and cancelling one branch settles
  // only once the other is cancelled too, which could hold the page open indefinitely.
  void response?.body?.cancel().catch(() => undefined);
  return response?.status ?? 503;
});

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('documentLink.title') };
}

export default async function CustomerDocumentPage({ params }: Props) {
  const { token } = await params;
  const status = await linkStatus(token);
  if (status === 404) notFound();
  const t = await getT();
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 p-6">
      <h1 className="text-2xl font-bold">{t('documentLink.title')}</h1>
      {status === 200 ? (
        <>
          <p>{t('documentLink.intro')}</p>
          <p>
            <a
              href={`/d/${token}/pdf`}
              target="_blank"
              rel="noopener"
              className="text-brand-700 underline"
            >
              {t('documentLink.open')}
            </a>
          </p>
          <AcceptDocument token={token} />
        </>
      ) : (
        <p role="status">{status === 410 ? t('documentLink.gone') : t('documentLink.busy')}</p>
      )}
    </main>
  );
}
