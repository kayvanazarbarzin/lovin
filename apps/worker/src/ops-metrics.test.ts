// Provider health for the alert rules (T-412, T-418): a channel provider is down while its breaker is
// open or one of its active accounts failed the last health check.
import { describe, expect, it } from 'vitest';
import { sampleOps, type OpsSources } from './ops-metrics.ts';

const NOW_MS = 1_000_000;
const ACCOUNTS = [
  { tenant_id: 't1', provider: 'bale', down: false },
  { tenant_id: 't1', provider: 'email', down: true },
  { tenant_id: 't1', provider: 'telegram', down: false },
  { tenant_id: 't1', provider: 'plugin', plugin_id: 'acme.sms', down: false },
  { tenant_id: 't1', provider: 'plugin', plugin_id: 'acme.chat', down: false },
];
// Break-glass sign-ins recorded in the last 15 minutes (T-563): two failed, none succeeded.
const SIGN_INS = [{ outcome: 'error', signins: 2 }];

function rows(sql: string) {
  if (sql.includes('FROM chnl.account')) return ACCOUNTS;
  if (sql.includes('FROM logs.audit_event')) return SIGN_INS;
  return [];
}

/** Stubs: the account and sign-in rows above, no other rows, and a breaker `open_until` per
 * provider (or plugin: the last part of the breaker key). */
function sources(openUntil: Record<string, number>): OpsSources {
  const pool = { query: async (sql: string) => ({ rows: rows(sql) }) };
  const bus = { manager: { consumers: { list: async function* () {} } } };
  const valkey = {
    time: async () => [String(NOW_MS / 1000), '0'],
    hget: async (key: string) => String(openUntil[key.split(':').at(-1) ?? ''] ?? 0),
  };
  return { pool, bus, valkey, aiGatewayUrl: null } as unknown as OpsSources;
}

async function channelUp(openUntil: Record<string, number>) {
  const samples = await sampleOps(sources(openUntil));
  const up = samples['lavin.provider.up'] ?? [];
  return Object.fromEntries(up.map((sample) => [sample.labels?.['provider'], sample.value]));
}

describe('lavin.provider.up for channels', () => {
  it('reads down when an account failed its health check, even with the breaker closed', async () => {
    expect(await channelUp({})).toEqual({ bale: 1, email: 0, telegram: 1, plugin: 1 });
  });

  it('reads down while the breaker is open, up again once its open period has passed', async () => {
    expect(await channelUp({ telegram: NOW_MS + 30_000 })).toMatchObject({ telegram: 0 });
    expect(await channelUp({ telegram: NOW_MS - 1 })).toMatchObject({ telegram: 1 });
  });

  it('reads the breaker of each plugin (T-548)', async () => {
    expect(await channelUp({ 'acme.chat': NOW_MS + 30_000 })).toMatchObject({ plugin: 0 });
  });
});

describe('lavin.auth.break_glass_recent (T-563)', () => {
  it('reports both outcomes, zero for one without sign-ins', async () => {
    const samples = await sampleOps(sources({}));
    expect(samples['lavin.auth.break_glass_recent']).toEqual([
      { value: 0, labels: { outcome: 'success' } },
      { value: 2, labels: { outcome: 'error' } },
    ]);
  });
});
