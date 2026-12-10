// Operations metrics the alert rules read (T-412, NFR-011), sampled each time the metric reader
// collects: the outbox backlog and its oldest event, open dead letters and JetStream consumer lag
// per consumer, provider health (channel circuit breakers, PBX connections, the AI gateway's model
// engines) and cases escalated for a missed SLA. Every source is sampled on its own; a source that
// cannot be read reports `lavin.ops.sample_ok{source} = 0` instead of stale values. Labels are
// bounded: consumer names, provider kinds and PBX connection names, never ids, tenants or text.
import { STREAM_NAME, type EventBus } from '@lavin/events';
import { observeGauges, type GaugeSamples } from '@lavin/observability';
import type { Redis } from 'ioredis';
import type pg from 'pg';

export interface OpsSources {
  pool: pg.Pool;
  bus: EventBus;
  /** The send throttle's Valkey (T-212); without it no channel breaker exists to read. */
  valkey: Redis | null;
  /** The AI gateway; its `/health/ready` says whether the model engines answer. */
  aiGatewayUrl: string | null;
}

type Sample = GaugeSamples[string];

const GAUGES = {
  'lavin.outbox.backlog': { description: 'Outbox events not yet published to NATS' },
  'lavin.outbox.oldest_age': { description: 'Age of the oldest unpublished event', unit: 's' },
  'lavin.dead_letter.open': { description: 'Dead letters not replayed, per consumer' },
  'lavin.consumer.pending': { description: 'Events a JetStream consumer has not acked yet' },
  'lavin.provider.up': { description: '1 when a channel, PBX or AI provider is healthy' },
  'lavin.sla.escalated': { description: 'Open cases escalated after a missed SLA' },
  'lavin.ops.sample_ok': { description: '1 when the source of these metrics could be read' },
};

async function outbox(pool: pg.Pool): Promise<GaugeSamples> {
  const { rows } = await pool.query<{ backlog: number; oldest: number }>(
    `SELECT count(*)::int AS backlog,
            coalesce(extract(epoch FROM now() - min(occurred_at)), 0)::float8 AS oldest
       FROM evnt.outbox WHERE published_at IS NULL`,
  );
  const dead = await pool.query<{ consumer: string; open: number }>(
    `SELECT consumer, count(*)::int AS open FROM evnt.dead_letter
      WHERE replayed_at IS NULL GROUP BY consumer`,
  );
  const sla = await pool.query<{ escalated: number }>(
    "SELECT count(*)::int AS escalated FROM care.ticket WHERE status = 'awaiting_supervisor'",
  );
  return {
    'lavin.outbox.backlog': [{ value: rows[0]?.backlog ?? 0 }],
    'lavin.outbox.oldest_age': [{ value: rows[0]?.oldest ?? 0 }],
    'lavin.dead_letter.open': dead.rows.map((row) => ({
      value: row.open,
      labels: { consumer: row.consumer },
    })),
    'lavin.sla.escalated': [{ value: sla.rows[0]?.escalated ?? 0 }],
  };
}

async function consumers(bus: EventBus): Promise<GaugeSamples> {
  const pending: Sample = [];
  for await (const info of bus.manager.consumers.list(STREAM_NAME)) {
    const value = info.num_pending + info.num_ack_pending;
    pending.push({ value, labels: { consumer: info.name } });
  }
  return { 'lavin.consumer.pending': pending };
}

/** Per channel provider: down while any tenant's circuit breaker for it is open (T-212). */
async function channels(pool: pg.Pool, valkey: Redis): Promise<Sample> {
  const { rows } = await pool.query<{ tenant_id: string; provider: string }>(
    "SELECT DISTINCT tenant_id, provider FROM chnl.account WHERE status = 'active'",
  );
  const [seconds = '0', micros = '0'] = (await valkey.time()).map(String);
  const now = Number(seconds) * 1000 + Math.floor(Number(micros) / 1000);
  const up = new Map<string, number>();
  for (const row of rows) {
    const key = `lavin:chnl:breaker:${row.tenant_id}:${row.provider}`;
    const openUntil = Number((await valkey.hget(key, 'open_until')) ?? 0);
    const healthy = openUntil > now ? 0 : 1;
    up.set(row.provider, Math.min(up.get(row.provider) ?? 1, healthy));
  }
  return [...up].map(([provider, value]) => ({ value, labels: { kind: 'channel', provider } }));
}

async function pbx(pool: pg.Pool): Promise<Sample> {
  const { rows } = await pool.query<{ name: string; status: string }>(
    "SELECT name, status FROM call.pbx_connection WHERE status <> 'disabled'",
  );
  return rows.map((row) => ({
    value: row.status === 'connected' ? 1 : 0,
    labels: { kind: 'pbx', provider: row.name },
  }));
}

async function ai(gatewayUrl: string): Promise<Sample> {
  const ready = await fetch(new URL('/health/ready', gatewayUrl), {
    signal: AbortSignal.timeout(5_000),
  }).then(
    (response) => response.ok,
    () => false,
  );
  return [{ value: ready ? 1 : 0, labels: { kind: 'ai', provider: 'engines' } }];
}

async function providers(sources: OpsSources): Promise<GaugeSamples> {
  const sampled = await Promise.all([
    sources.valkey ? channels(sources.pool, sources.valkey) : [],
    pbx(sources.pool),
    sources.aiGatewayUrl ? ai(sources.aiGatewayUrl) : [],
  ]);
  return { 'lavin.provider.up': sampled.flat() };
}

/** Reads every source; one that fails is reported as such and leaves its gauges out. */
export async function sampleOps(sources: OpsSources): Promise<GaugeSamples> {
  const reads: [string, () => Promise<GaugeSamples>][] = [
    ['database', () => outbox(sources.pool)],
    ['nats', () => consumers(sources.bus)],
    ['providers', () => providers(sources)],
  ];
  const results = await Promise.allSettled(reads.map(([, read]) => read()));
  const samples: GaugeSamples = { 'lavin.ops.sample_ok': [] };
  results.forEach((result, index) => {
    const source = reads[index]?.[0] ?? 'unknown';
    samples['lavin.ops.sample_ok']?.push({
      value: result.status === 'fulfilled' ? 1 : 0,
      labels: { source },
    });
    if (result.status === 'fulfilled') Object.assign(samples, result.value);
  });
  return samples;
}

export function startOpsMetrics(sources: OpsSources) {
  return observeGauges(GAUGES, () => sampleOps(sources));
}
