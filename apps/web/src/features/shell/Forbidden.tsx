// The page a signed-in user sees when the API (or, for pages without a read call, /me) refuses.
import type { MessageKey } from '@lavin/i18n';
import { getT } from '../../lib/locale.ts';

export async function Forbidden({ title }: { title: MessageKey }) {
  const t = await getT();
  return (
    <main className="flex flex-col gap-2 p-6">
      <h1 className="text-xl font-semibold">{t(title)}</h1>
      <p role="alert" data-testid="forbidden" className="text-danger-600">
        {t('common.forbidden')}
      </p>
    </main>
  );
}
