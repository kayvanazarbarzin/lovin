// Send throttle (T-212, ADR-005 §Channel 5, KPI-09), shared by every worker process through Valkey:
// a token bucket per account (limits from `channels.rate_limits`) and a circuit breaker per tenant
// and provider. After `failureThreshold` consecutive failed sends the breaker opens: sends of that
// channel are deferred (the event is redelivered later, never dead-lettered) while other channels,
// which have their own consumers, keep going. When the open period ends, exactly one send is let
// through as the probe; its success closes the breaker, its failure opens it again. The clock is
// the Valkey server's, so processes agree on it. Each plugin adapter (T-548) has its own breaker, so
// one plugin cannot hold up another; a health pass in which the plugin answered for none of its
// accounts counts like one failed send, and a pass in which it answered up clears the count (an open
// breaker still waits for its probe), so a plugin that stays down opens before sends pile up.
import { DeferredError } from '@lavin/events';
import { readChannelRateLimit, type RateLimitedProvider } from '@lavin/settings';
import type { Pool } from 'pg';

/** The part of an ioredis client the throttle uses. */
export interface ValkeyScripts {
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

export interface ThrottleOptions {
  valkey: ValkeyScripts;
  /** Consecutive failures that open the breaker; default 5. */
  failureThreshold?: number;
  /** How long an open breaker defers sends before a probe; default 30 s. */
  openMs?: number;
  /** Lease of the single half-open probe, in case its process dies; default 30 s. */
  probeMs?: number;
  /** Longest in-process wait for a rate token before the send is deferred; default 1 s. */
  maxWaitMs?: number;
}

export interface SendTarget {
  tenantId: string;
  provider: RateLimitedProvider;
  accountId: string;
  /** A breaker narrower than the provider's: the plugin id for plugin channels (T-548). */
  scope?: string | undefined;
}

export type BreakerTarget = Pick<SendTarget, 'tenantId' | 'provider' | 'scope'>;

const breakerKey = ({ tenantId, provider, scope }: BreakerTarget) =>
  `lavin:chnl:breaker:${tenantId}:${provider}${scope ? `:${scope}` : ''}`;

/** One admitted send. Report how the provider call went; `release` (always, in `finally`) frees an
 * unused probe lease when the send never reached the provider (duplicate, refused). */
export interface Permit {
  succeeded(): Promise<void>;
  /** The error to throw: a DeferredError when this failure left the breaker open. */
  failed(error: unknown): Promise<unknown>;
  release(): Promise<void>;
}

const NOW = `local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)`;

/** Takes one token; returns 0, or the ms until a token is due. */
const TAKE_TOKEN = `${NOW}
local rate = tonumber(ARGV[1])
local burst = tonumber(ARGV[2])
local state = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens = tonumber(state[1]) or burst
local at = tonumber(state[2]) or now
tokens = math.min(burst, tokens + math.max(0, now - at) * rate / 1000)
local wait = 0
if tokens >= 1 then tokens = tokens - 1 else wait = math.ceil((1 - tokens) * 1000 / rate) end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'at', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(burst * 1000 / rate) + 1000)
return wait`;

/** 0 = closed, -1 = this caller is the half-open probe, > 0 = ms to wait. */
const ADMIT = `${NOW}
local state = redis.call('HMGET', KEYS[1], 'open_until', 'probe_until')
local openUntil = tonumber(state[1]) or 0
if openUntil == 0 then return 0 end
if now < openUntil then return openUntil - now end
local probeUntil = tonumber(state[2]) or 0
if now < probeUntil then return math.min(probeUntil - now, tonumber(ARGV[2])) end
redis.call('HSET', KEYS[1], 'probe_until', now + tonumber(ARGV[1]))
return -1`;

/** Counts a failure; returns the open period in ms when the breaker is (now) open, else 0. */
const FAILED = `${NOW}
local failures = redis.call('HINCRBY', KEYS[1], 'failures', 1)
local openUntil = tonumber(redis.call('HGET', KEYS[1], 'open_until')) or 0
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]))
if openUntil == 0 and failures < tonumber(ARGV[1]) then return 0 end
redis.call('HSET', KEYS[1], 'open_until', now + tonumber(ARGV[2]), 'probe_until', 0)
return tonumber(ARGV[2])`;

const RELEASE_PROBE = `if redis.call('EXISTS', KEYS[1]) == 1 then
  redis.call('HSET', KEYS[1], 'probe_until', 0) end
return 0`;

/** A good health check: failures are no longer consecutive; an open breaker stays open. */
const HEALTHY = `if redis.call('EXISTS', KEYS[1]) == 1 then
  redis.call('HSET', KEYS[1], 'failures', 0) end
return 0`;

/** While a probe is in flight, others look again this soon instead of waiting out its lease. */
const PROBE_BUSY_MS = 1_000;
/** A breaker key with no new failure for this long is forgotten (closed). */
const BREAKER_MEMORY_MS = 10 * 60_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const jitter = () => Math.floor(Math.random() * 250);

interface Settings {
  run: (script: string, key: string, ...args: number[]) => Promise<number>;
  threshold: number;
  openMs: number;
  probeMs: number;
  maxWaitMs: number;
}

async function takeToken(settings: Settings, pool: Pool, target: SendTarget) {
  const limit = await readChannelRateLimit(pool, target.tenantId, target.provider);
  const key = `lavin:chnl:rate:${target.accountId}`;
  for (;;) {
    const wait = await settings.run(TAKE_TOKEN, key, limit.per_second, limit.burst);
    if (wait === 0) return;
    if (wait > settings.maxWaitMs)
      throw new DeferredError(`${target.provider} account rate limit`, wait + jitter());
    await sleep(wait);
  }
}

function permitFor(
  settings: Settings,
  input: { breaker: string; provider: string; probe: boolean },
) {
  const { run } = settings;
  let probe = input.probe;
  return {
    async succeeded() {
      probe = false;
      await run('return redis.call("DEL", KEYS[1])', input.breaker);
    },
    async failed(error: unknown) {
      probe = false;
      const args = [settings.threshold, settings.openMs, BREAKER_MEMORY_MS];
      const open = await run(FAILED, input.breaker, ...args);
      if (open === 0) return error;
      return new DeferredError(`${input.provider} circuit open`, open + jitter());
    },
    async release() {
      if (probe) await run(RELEASE_PROBE, input.breaker);
      probe = false;
    },
  } satisfies Permit;
}

export function channelThrottle(options: ThrottleOptions) {
  const settings: Settings = {
    run: async (script, key, ...args) => Number(await options.valkey.eval(script, 1, key, ...args)),
    threshold: options.failureThreshold ?? 5,
    openMs: options.openMs ?? 30_000,
    probeMs: options.probeMs ?? 30_000,
    maxWaitMs: options.maxWaitMs ?? 1_000,
  };

  /** Admits one send or throws DeferredError (breaker open, or rate limit far off). */
  async function admit(pool: Pool, target: SendTarget): Promise<Permit> {
    const breaker = breakerKey(target);
    const state = await settings.run(ADMIT, breaker, settings.probeMs, PROBE_BUSY_MS);
    if (state > 0) throw new DeferredError(`${target.provider} circuit open`, state + jitter());
    const permit = permitFor(settings, { breaker, provider: target.provider, probe: state === -1 });
    try {
      await takeToken(settings, pool, target);
    } catch (error) {
      await permit.release();
      throw error;
    }
    return permit;
  }

  /** Counts a failed health check of the channel as one failure of its breaker. */
  async function healthFailed(target: BreakerTarget) {
    const args = [settings.threshold, settings.openMs, BREAKER_MEMORY_MS];
    await settings.run(FAILED, breakerKey(target), ...args);
  }

  /** A passed health check ends the run of consecutive failures. */
  async function healthPassed(target: BreakerTarget) {
    await settings.run(HEALTHY, breakerKey(target));
  }

  return { admit, healthFailed, healthPassed };
}

export type ChannelThrottle = ReturnType<typeof channelThrottle>;

const UNTHROTTLED: Permit = {
  succeeded: async () => undefined,
  failed: async (error) => error,
  release: async () => undefined,
};

/** A permit from `throttle`, or a no-op one when the deployment runs without Valkey. */
export function admitSend(
  throttle: ChannelThrottle | undefined,
  pool: Pool,
  target: SendTarget,
): Promise<Permit> {
  return throttle ? throttle.admit(pool, target) : Promise.resolve(UNTHROTTLED);
}
