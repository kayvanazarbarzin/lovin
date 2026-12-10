// The load run's 200 users (T-415): realm users with a Lavin profile and a role (seed.ts), each
// with its own token. A password login is costly for Keycloak, so a user logs in once and then
// refreshes its token shortly before it runs out (access tokens live 300 s in the realm).
import { TEST_CLIENT, type RealmUser } from './keycloak.ts';
import { form, send } from './http.ts';
import type { Group } from './load-mix.ts';
import type { Person } from './seed.ts';

const TOKEN_URL = 'http://keycloak:8080/realms/lavin/protocol/openid-connect/token';
/** Refresh this long before the token expires. */
const MARGIN_MS = 60_000;

interface Grant {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

async function grant(values: Record<string, string>, who: string) {
  const answer = await send<Grant>(TOKEN_URL, form({ client_id: TEST_CLIENT, ...values }));
  const { access_token: access, refresh_token: refresh, expires_in: life } = answer.body ?? {};
  if (!access || !refresh || !life) throw new Error(`token for ${who}: ${answer.status}`);
  return { access, refresh, until: Date.now() + life * 1000 - MARGIN_MS };
}

/** A function that returns a valid access token for `user`, refreshing it when needed. */
export function tokenSource(user: RealmUser) {
  let current: Awaited<ReturnType<typeof grant>> | null = null;
  const login = () =>
    grant(
      { grant_type: 'password', username: user.username, password: user.password, scope: 'openid' },
      user.username,
    );
  return async () => {
    if (current && Date.now() < current.until) return current.access;
    const refreshed = current
      ? await grant(
          { grant_type: 'refresh_token', refresh_token: current.refresh },
          user.username,
        ).catch(() => null)
      : null;
    current = refreshed ?? (await login());
    return current.access;
  };
}

export interface VirtualUser {
  group: Group;
  person: Person;
  token: () => Promise<string>;
  /** Agents: the conversation assigned to them. */
  conversation?: string;
  busy: boolean;
}

/** Runs `work` over `items` with at most `width` in flight; results keep the input order. */
export async function inBatches<T, R>(items: T[], width: number, work: (item: T) => Promise<R>) {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane));
  return results;
}
