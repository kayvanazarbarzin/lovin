// Operations metrics the alert rules read (T-412, NFR-011), sampled each time the metric reader
// collects: the outbox backlog and its oldest event, open dead letters and JetStream consumer lag
// per consumer, provider health (channel circuit breakers, PBX connections, the AI gateway's model
// engines), cases escalated for a missed SLA, and (T-413) the age the backup alert compares: per kind
// the newest successful backup, and 1.5 × the backup interval; (T-563) break-glass sign-ins recorded
// in the last 15 minutes. Every source is sampled on its own; a source that cannot be read reports
// `lavin.ops.sample_ok{source} = 0` instead of stale values. Labels are bounded: consumer names,
// provider kinds, PBX connection names and outcomes, never ids, tenants or text.
import { recentBreakGlassSignIns } from '@lavin/api';
import { STREAM_NAME, type EventBus } from '@lavin/events';
import { observeGauges, type GaugeSamples } from '@lavin/observability';
import { BACKUP_SCHEDULE_KEY, readBackupSettings } from '@lavin/settings';
import type { Redis } from 'ioredis';
import type pg from 'pg';

export interface OpsSources {
  pool: pg.Pool;
  /** The tenant whose break-glass sign-ins the alert counts (T-563). */
  tenantId: string;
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
  'lavin.auth.break_glass_recent': {
    description: 'Break-glass sign-ins recorded in the last 15 minutes, per outcome',
  },
  'lavin.ops.sample_ok': { description: '1 when the source of these metrics could be read' },
  'lavin.backup.last_success_timestamp': {
    description: 'Newest successful backup per kind, or when backups were last switched on',
    unit: 's',
  },
  'lavin.backup.max_age': { description: 'Age a backup may reach before the alert', unit: 's' },
};

/** Only while backups are on: the alert must not fire for an installation that has them off. */
async function backups(pool: pg.Pool): Promise<GaugeSamples> {
  const { schedule } = await readBackupSettings(pool);
  if (!schedule.enabled) return {};
  const { rows } = await pool.query<{ kind: string; at: number | null }>(
    `SELECT k.kind, extract(epoch FROM greatest(
              (SELECT max(finished_at) FROM logs.backup_run r
                WHERE r.kind = k.kind AND r.status = 'succeeded'),
              (SELECT max(activated_at) FROM conf.value
                WHERE key = $1 AND status = 'active' AND environment = 'prod'
                  AND tenant_id IS NULL AND scope_id IS NULL)))::float8 AS at
       FROM (VALUES ('database'), ('files')) AS k (kind)`,
    [BACKUP_SCHEDULE_KEY],
  );
  return {
    'lavin.backup.last_success_timestamp': rows
      .filter((row) => row.at !== null)
      .map((row) => ({ value: row.at ?? 0, labels: { kind: row.kind } })),
    'lavin.backup.max_age': [{ value: schedule.interval_minutes * 60 * 1.5 }],
  };
}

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

/**
 * Per channel provider: down while any tenant's circuit breaker for it is open (T-212) or one of
 * its active accounts failed the last health check (T-201). The health result holds between the
 * checks, so an outage reads as down without traffic and between the breaker's probes (T-418).
 * Plugin channels have a breaker per plugin (T-548); they share the one `plugin` series.
 */
async function channels(pool: pg.Pool, valkey: Redis): Promise<Sample> {
  const { rows } = await pool.query<{
    tenant_id: string;
    provider: string;
    plugin_id: string | null;
    down: boolean;
  }>(
    `SELECT tenant_id, provider, plugin_id, bool_or(health = 'down') AS down FROM chnl.account
      WHERE status = 'active' GROUP BY tenant_id, provider, plugin_id`,
  );
  const [seconds = '0', micros = '0'] = (await valkey.time()).map(String);
  const now = Number(seconds) * 1000 + Math.floor(Number(micros) / 1000);
  const up = new Map<string, number>();
  for (const row of rows) {
    const scope = row.plugin_id ? `:${row.plugin_id}` : '';
    const key = `lavin:chnl:breaker:${row.tenant_id}:${row.provider}${scope}`;
    const openUntil = Number((await valkey.hget(key, 'open_until')) ?? 0);
    const healthy = row.down || openUntil > now ? 0 : 1;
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

/** Both outcomes always report, so the series exist before the first sign-in. */
async function breakGlass(pool: pg.Pool, tenantId: string): Promise<GaugeSamples> {
  const recent = await recentBreakGlassSignIns(pool, tenantId);
  return {
    'lavin.auth.break_glass_recent': [
      { value: recent.success, labels: { outcome: 'success' } },
      { value: recent.error, labels: { outcome: 'error' } },
    ],
  };
}

/** Reads every source; one that fails is reported as such and leaves its gauges out. */
export async function sampleOps(sources: OpsSources): Promise<GaugeSamples> {
  const reads: [string, () => Promise<GaugeSamples>][] = [
    [
      'database',
      async () => ({
        ...(await outbox(sources.pool)),
        ...(await backups(sources.pool)),
        ...(await breakGlass(sources.pool, sources.tenantId)),
      }),
    ],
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
