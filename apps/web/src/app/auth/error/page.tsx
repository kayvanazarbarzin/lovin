import { getT } from '../../../lib/locale.ts';

/** Public: shown when a login callback cannot be completed. */
export default async function LoginError() {
  const t = await getT();
  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 p-8 text-center">
      <p role="alert" className="text-danger-600">
        {t('auth.loginFailed')}
      </p>
      <a href="/auth/login" className="text-brand-600 underline">
        {t('auth.signIn')}
      </a>
    </main>
  );
}
