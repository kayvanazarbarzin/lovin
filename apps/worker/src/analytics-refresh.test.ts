import type { EventEnvelope } from '@lavin/events';
import type pg from 'pg';
import type { ClientBase } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyticsRefresh, DEBOUNCE_MS, debounced } from './analytics-refresh.ts';
import { createHealth } from './health.ts';

afterEach(() => {
  vi.useRealTimers();
});

describe('debounced', () => {
  it('wakes once per burst, after the delay from its first nudge', () => {
    vi.useFakeTimers();
    const wake = vi.fn();
    const timer = debounced(wake, 1000);
    timer.nudge();
    vi.advanceTimersByTime(600);
    timer.nudge();
    timer.nudge();
    vi.advanceTimersByTime(399);
    expect(wake).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(wake).toHaveBeenCalledTimes(1);
    timer.nudge();
    vi.advanceTimersByTime(1000);
    expect(wake).toHaveBeenCalledTimes(2);
    timer.nudge();
    timer.cancel();
    vi.advanceTimersByTime(1000);
    expect(wake).toHaveBeenCalledTimes(2);
  });
});

describe('analyticsRefresh', () => {
  it('refreshes at start and once after a burst of lead/campaign events', async () => {
    vi.useFakeTimers();
    const queries: string[] = [];
    const lavin = {
      query: (sql: string) => {
        queries.push(sql);
        return Promise.resolve({ rows: [] });
      },
    } as unknown as pg.Pool;
    const refresh = analyticsRefresh(
      { lavin },
      createHealth(() => undefined),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(queries).toEqual(['SELECT sale.refresh_analytics()', 'SELECT mktg.refresh_analytics()']);
    expect(refresh.consumer.eventTypes).toContain('crm.lead.changed.v1');
    const event = {} as EventEnvelope;
    for (let index = 0; index < 50; index++)
      await refresh.consumer.handler(event, {} as ClientBase);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
    expect(queries).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(queries).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(queries).toHaveLength(4); // nothing changed: next refresh on the 15-minute schedule
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(queries).toHaveLength(6);
    const stopping = refresh.job.stop();
    await vi.advanceTimersByTimeAsync(0);
    await stopping;
  });
});
