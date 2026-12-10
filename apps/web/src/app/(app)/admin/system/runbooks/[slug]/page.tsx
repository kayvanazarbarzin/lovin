// One operations runbook (T-419), read-only, as plain text: each line takes its own direction, so
// Persian steps read right to left and commands left to right. Same audience as /admin/system (the
// API's tenant-wide `admin.settings.view`, from /me): the contact list may hold phone numbers.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Forbidden } from '../../../../../../features/shell/Forbidden.tsx';
import {
  isRunbook,
  readRunbook,
  runbookPath,
  runbookTitle,
} from '../../../../../../features/system/runbooks.ts';
import { getT } from '../../../../../../lib/locale.ts';
import { loadMe } from '../../../../../../lib/me.ts';
import { requireSession } from '../../../../../../lib/session.ts';

export const dynamic = 'force-dynamic';

export default async function RunbookPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!isRunbook(slug)) notFound();
  await requireSession(`/admin/system/runbooks/${slug}`);
  const [t, me] = await Promise.all([getT(), loadMe()]);
  if (me?.permissions['admin.settings.view'] !== 'tenant')
    return <Forbidden title={runbookTitle(slug)} />;
  const text = await readRunbook(slug);
  return (
    <main className="flex flex-col gap-4 p-6">
      <Link href="/admin/system" className="text-sm underline">
        {t('system.runbooks.back')}
      </Link>
      <h1 className="text-xl font-semibold">{t(runbookTitle(slug))}</h1>
      {text === null ? (
        <p role="alert" className="text-danger-600">
          {t('system.runbooks.missing', { path: runbookPath(slug) })}
        </p>
      ) : (
        <pre className="whitespace-pre-wrap text-start font-sans leading-7 [unicode-bidi:plaintext]">
          {text}
        </pre>
      )}
    </main>
  );
}
