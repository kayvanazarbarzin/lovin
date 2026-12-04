// The tenant's outbound proxy for one provider (setting `channels.proxy`, T-203). Providers the admin
// did not pick connect directly. One ProxyAgent per proxy endpoint+login is reused across calls.
import { readChannelProxy, type Kek, type ProxyProvider } from '@lavin/settings';
import type { Pool } from 'pg';
import { ProxyAgent, type Dispatcher } from 'undici';

const agents = new Map<string, ProxyAgent>();
const MAX_AGENTS = 50;

function agentFor(url: string, auth: { username: string; password: string } | null) {
  const key = JSON.stringify([url, auth?.username, auth?.password]);
  let agent = agents.get(key);
  if (!agent) {
    if (agents.size >= MAX_AGENTS) agents.clear();
    const token = auth
      ? `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`
      : undefined;
    agent = new ProxyAgent({ uri: url, ...(token ? { token } : {}) });
    agents.set(key, agent);
  }
  return agent;
}

export async function proxyDispatcher(
  deps: { pool: Pool; kek: Kek },
  tenantId: string,
  provider: ProxyProvider,
): Promise<Dispatcher | undefined> {
  const proxy = await readChannelProxy(deps.pool, deps.kek, tenantId);
  if (!proxy || !proxy.providers.includes(provider)) return undefined;
  return agentFor(proxy.url, proxy.auth);
}
