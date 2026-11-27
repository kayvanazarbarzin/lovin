import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from './config.ts';
import { createHealth, FAILURE_THRESHOLD, serveHealth } from './health.ts';
import { startLoop, type Outcome } from './loop.ts';

const BASE_ENV = {
  LAVIN_APP_DB_PASSWORD: 'app-secret',
  NATS_PASSWORD: 'nats-secret',
  LAVIN_TENANT_ID: '7d4c2a3e-0b1f-4c8e-9a6d-2f5e8b1c3a90',
};

const settled = () => new Promise((resolve) => setTimeout(resolve, 30));

describe('startLoop', () => {
  it('runs again at once while there is more work, then idles', async () => {
    const results = [true, true, false];
    const step = vi.fn(async () => results.shift() ?? false);
    const loop = startLoop({ step, idleMs: 60_000, report: () => undefined });
    await settled();
    await loop.stop();
    expect(step).toHaveBeenCalledTimes(3);
  });

  it('reports failures, backs off and recovers', async () => {
    const outcomes: Outcome[] = [];
    let calls = 0;
    const step = async () => {
      calls++;
      if (calls <= 2) throw new Error('database down');
      return false;
    };
    const loop = startLoop({
      step,
      idleMs: 60_000,
      backoff: { baseMs: 1, capMs: 2 },
      report: (outcome) => outcomes.push(outcome),
    });
    await settled();
    await loop.stop();
    expect(outcomes.map((outcome) => outcome.ok)).toEqual([false, false, true]);
  });

  it('stop waits for the running step to finish', async () => {
    let finished = false;
    const step = async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      finished = true;
      return false;
    };
    const loop = startLoop({ step, idleMs: 60_000, report: () => undefined });
    await loop.stop();
    expect(finished).toBe(true);
  });
});

describe('health', () => {
  it(`fails a job after ${FAILURE_THRESHOLD} consecutive failures; a success resets it`, () => {
    const log = vi.fn();
    const health = createHealth(log);
    const report = health.reporter('engine-relay');
    for (let i = 0; i < FAILURE_THRESHOLD; i++) report({ ok: false, error: new Error('x') });
    expect(health.snapshot().status).toBe('unavailable');
    expect(log).toHaveBeenCalledTimes(FAILURE_THRESHOLD);
    report({ ok: true });
    expect(health.snapshot().status).toBe('ok');
    expect(health.snapshot({ nats: false }).status).toBe('unavailable');
  });

  it('serves 200, 503 and 404 without error text', async () => {
    const health = createHealth(() => undefined);
    const report = health.reporter('task-projector');
    const { url, server } = await serveHealth(() => health.snapshot(), {
      host: '127.0.0.1',
      port: 0,
    });
    try {
      expect((await fetch(url)).status).toBe(200);
      for (let i = 0; i < FAILURE_THRESHOLD; i++)
        report({ ok: false, error: new Error('lead 09121234567') });
      const failing = await fetch(url);
      expect(failing.status).toBe(503);
      expect(await failing.text()).not.toContain('0912');
      expect((await fetch(url.replace('/health', '/other'))).status).toBe(404);
    } finally {
      server.close();
    }
  });
});

describe('loadConfig', () => {
  it('lists missing settings by name only', () => {
    expect(() => loadConfig({ NATS_PASSWORD: 'nats-secret' })).toThrow(
      /LAVIN_APP_DB_PASSWORD, LAVIN_TENANT_ID/,
    );
    expect(() => loadConfig({ NATS_PASSWORD: 'nats-secret' })).not.toThrow(/nats-secret/);
  });

  it('keeps the engine, REST and CRM jobs off unless configured', () => {
    const config = loadConfig(BASE_ENV);
    expect([config.engineDatabase, config.flowable, config.corteza]).toEqual([null, null, null]);
  });

  it('engine database defaults to the Lavin Postgres host; Corteza needs the KEK file and client id', () => {
    const config = loadConfig({ ...BASE_ENV, FLOWABLE_DB_PASSWORD: 'engine-secret' });
    expect(config.engineDatabase).toMatchObject({ host: '127.0.0.1', user: 'flowable' });
    expect(() => loadConfig({ ...BASE_ENV, CORTEZA_API_URL: 'http://corteza:80' })).toThrow(
      /LAVIN_KEK_FILE, CORTEZA_CLIENT_ID/,
    );
  });
});
