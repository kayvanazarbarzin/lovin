// Test support (not exported): the adapter's client on the least-privilege service account, on
// top of the Corteza stack from @lavin/test-kit. Used by the crm-adapter integration tests only.
import type { CortezaStack } from '@lavin/test-kit';
import { cortezaClient } from './corteza.ts';
import { provisionServiceAccount } from './provision.ts';
import { ensureCrmSchema } from './schema.ts';
import { clientCredentialsToken } from './token.ts';

export { startCorteza, type CortezaStack } from '@lavin/test-kit';

/**
 * Admin client (super-admin JWT) plus the adapter's client on the least-privilege service account
 * (namespace `lavin_crm` and its modules created first, as `pnpm crm:setup` does).
 */
export async function serviceAccount(stack: CortezaStack) {
  const baseUrl = stack.baseUrl;
  const admin = cortezaClient({ baseUrl, token: () => stack.token });
  await ensureCrmSchema(admin);
  const { clientId, secret } = await provisionServiceAccount(admin, 'lavin_crm');
  const token = clientCredentialsToken({ baseUrl, clientId, secret: async () => secret });
  return { admin, client: cortezaClient({ baseUrl, token }) };
}
