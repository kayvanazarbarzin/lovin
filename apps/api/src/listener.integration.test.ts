// T-570: every SSE stream listens through one Postgres connection per pool. Many subscribers on two
// channels hold one connection (the pool has three); a NOTIFY reaches only its channel's
// subscribers with its payload; the connection goes back once nobody listens; after the backend is
// terminated every subscriber is woken without a payload and later NOTIFYs still arrive. T-575: a
// stream whose client left before it opened does not listen at all.
import { disableRyukOnWindows, startLavinDatabase, type LavinDatabase } from '@lavin/test-kit';
import pg from 'pg';
import Fastify, { type FastifyRequest } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { listen } from './listener.ts';
import { openEventStream } from './sse.ts';

disableRyukOnWindows();
let database: LavinDatabase;
let pool: pg.Pool;

beforeAll(async () => {
  database = await startLavinDatabase();
  pool = new pg.Pool({ ...database.app, max: 3 });
}, 300_000);

afterAll(async () => {
  await pool?.end();
  await database?.container.stop();
});

const inUse = () => pool.totalCount - pool.idleCount;
const notify = (channel: string, payload: string) =>
  pool.query('SELECT pg_notify($1, $2)', [channel, payload]);

function recorder() {
  const payloads: (string | undefined)[] = [];
  return { payloads, wake: (payload: string | undefined) => void payloads.push(payload) };
}

describe('shared LISTEN connection (T-570)', () => {
  it('holds one connection for many subscribers; a NOTIFY reaches only its channel', async () => {
    const boards = Array.from({ length: 10 }, recorder);
    const bells = Array.from({ length: 10 }, recorder);
    const stops = await Promise.all([
      ...boards.map((board) => listen(pool, 'test_board', board.wake)),
      ...bells.map((bell) => listen(pool, 'test_bell', bell.wake)),
    ]);
    expect(inUse()).toBe(1);
    await notify('test_bell', 'user-1');
    await vi.waitFor(() => expect(bells.every((bell) => bell.payloads[0] === 'user-1')).toBe(true));
    expect(boards.every((board) => board.payloads.length === 0)).toBe(true);
    for (const stop of stops) stop();
    await vi.waitFor(() => expect(inUse()).toBe(0));
    await notify('test_bell', 'user-2');
    expect(bells.every((bell) => bell.payloads.length === 1)).toBe(true);
  });

  it('after a lost connection wakes every subscriber and keeps delivering', async () => {
    const board = recorder();
    const bell = recorder();
    const stops = [
      await listen(pool, 'test_board', board.wake),
      await listen(pool, 'test_bell', bell.wake),
    ];
    const { rowCount } = await pool.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE query LIKE 'LISTEN test_%' AND pid <> pg_backend_pid()`,
    );
    expect(rowCount).toBe(1);
    await vi.waitFor(() => expect(board.payloads).toEqual([undefined]), { timeout: 10_000 });
    expect(bell.payloads).toEqual([undefined]);
    expect(inUse()).toBe(1);
    await notify('test_board', 'after');
    await vi.waitFor(() => expect(board.payloads).toEqual([undefined, 'after']));
    expect(bell.payloads).toEqual([undefined]);
    for (const stop of stops) stop();
    await vi.waitFor(() => expect(inUse()).toBe(0));
  });

  it('a stream whose client left while the route was still awaiting does not listen', async () => {
    let gone: FastifyRequest | undefined;
    let opened: Promise<void> | undefined;
    let resume = () => {};
    const app = Fastify();
    app.get('/stream', async (request, reply) => {
      gone = request;
      await new Promise<void>((resolve) => (resume = resolve));
      opened = openEventStream(
        pool,
        { request, reply },
        { channel: 'test_left', flush: async () => {} },
      );
      await opened;
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const client = new AbortController();
    const response = fetch(`${address}/stream`, { signal: client.signal }).catch(() => undefined);
    await vi.waitFor(() => expect(gone).toBeDefined());
    client.abort();
    await response;
    await vi.waitFor(() => expect(gone?.raw.destroyed).toBe(true));
    resume();
    await vi.waitFor(() => expect(opened).toBeDefined());
    await opened;
    expect(inUse()).toBe(0);
    await app.close();
  });
});
