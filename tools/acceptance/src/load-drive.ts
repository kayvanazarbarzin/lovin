// The load generator of T-415: an open model at a fixed arrival rate. Every 1/rate seconds the next
// class of the rotation is sent by a free user of a group allowed to send it, whatever the answers
// take; a slot with no free user (or no movable card) is counted as skipped, never queued. Only the
// API call is timed: a token refresh happens before the clock starts.
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { CardCycle, CycleDraft } from './load-cards.ts';
import { MIX, rotation, type ClassName, type Sample } from './load-mix.ts';
import type { VirtualUser } from './load-users.ts';

export interface Plan {
  api: string;
  rate: number;
  warmupSeconds: number;
  seconds: number;
  board: { id: string; changes: string; resubmitted: string };
  /** Ends the run early (the chaos run stops its traffic when the scenarios are done, T-418). */
  signal?: AbortSignal;
}

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

type Prepared = { call: Call; draft?: CycleDraft } | null;

let serial = 0;
const phone = () => `+98912${String(3_000_000 + (serial++ % 6_999_999)).padStart(7, '0')}`;

/** The request a class sends for `user`; null when there is nothing to send (no ready card). */
function prepare(name: ClassName, user: VirtualUser, plan: Plan, cards: CardCycle): Prepared {
  const conversation = `/inbox/conversations/${user.conversation ?? ''}/messages`;
  if (name === 'lead_list') return { call: { method: 'GET', path: '/leads?limit=25' } };
  if (name === 'board') return { call: { method: 'GET', path: `/tasks/boards/${plan.board.id}` } };
  if (name === 'inbox_list')
    return { call: { method: 'GET', path: '/inbox/conversations?limit=25' } };
  if (name === 'inbox_thread') return { call: { method: 'GET', path: conversation } };
  if (name === 'dashboard') return { call: { method: 'GET', path: '/reports/dashboard' } };
  if (name === 'lead_create') {
    const body = { source: 'manual', full_name: `سرنخ آزمون بار ${serial}`, phone: phone() };
    return { call: { method: 'POST', path: '/leads', body } };
  }
  if (name === 'inbox_reply') {
    const body = { text: 'پاسخ آزمون بار', client_msg_id: randomUUID() };
    return { call: { method: 'POST', path: conversation, body } };
  }
  const draft = cards.take();
  if (!draft?.card) return null;
  const rework = draft.card.step === 'review';
  const body = {
    target_column_id: rework ? plan.board.changes : plan.board.resubmitted,
    expected_version: draft.card.version,
    ...(rework ? { form_data: { reason: 'اصلاح در آزمون بار' } } : {}),
  };
  return { call: { method: 'POST', path: `/tasks/${draft.card.id}/transition`, body }, draft };
}

async function timed(plan: Plan, user: VirtualUser, call: Call) {
  const headers: Record<string, string> = { authorization: `Bearer ${await user.token()}` };
  if (call.body !== undefined) headers['content-type'] = 'application/json';
  const body = call.body === undefined ? null : JSON.stringify(call.body);
  const started = performance.now();
  // The whole body is read (as a browser would) but not parsed: parsing is the client's time.
  const answer = await fetch(`${plan.api}${call.path}`, {
    method: call.method,
    headers,
    body,
    signal: AbortSignal.timeout(30_000),
  })
    .then(async (response) => ({
      status: response.status,
      bytes: (await response.arrayBuffer()).byteLength,
    }))
    .catch(() => ({ status: 0, bytes: 0 }));
  return { ...answer, ms: performance.now() - started };
}

/** Free users per class, taken round-robin so the load spreads over all of them. */
function picker(users: VirtualUser[]) {
  const pools = new Map(
    MIX.map((item) => [item.name, users.filter((user) => item.groups.includes(user.group))]),
  );
  const cursor = new Map<ClassName, number>();
  return (name: ClassName) => {
    const pool = pools.get(name) ?? [];
    const start = cursor.get(name) ?? 0;
    for (let step = 0; step < pool.length; step += 1) {
      const user = pool[(start + step) % pool.length];
      if (user && !user.busy) {
        cursor.set(name, (start + step + 1) % pool.length);
        return user;
      }
    }
    return null;
  };
}

export interface Driven {
  samples: Sample[];
  skipped: Record<string, number>;
  issued: number;
  measuredSeconds: number;
}

/** Calls `fire(0…total-1)` at `rate` per second, on schedule even when answers are slow. */
function atRate(total: number, plan: Plan, fire: (index: number) => void) {
  const started = performance.now();
  let issued = 0;
  return new Promise<number>((resolve) => {
    const tick = setInterval(() => {
      const due = Math.min(total, Math.floor(((performance.now() - started) / 1000) * plan.rate));
      for (; issued < due; issued += 1) fire(issued);
      if (issued >= total || plan.signal?.aborted) {
        clearInterval(tick);
        resolve(issued);
      }
    }, 5);
  });
}

/** Sends the mix for warm-up + measured seconds; samples of the warm-up are dropped. */
export async function drive(plan: Plan, users: VirtualUser[], cards: CardCycle): Promise<Driven> {
  const slots = rotation();
  const free = picker(users);
  const total = Math.round((plan.warmupSeconds + plan.seconds) * plan.rate);
  const warm = Math.round(plan.warmupSeconds * plan.rate);
  const samples: Sample[] = [];
  const skipped: Record<string, number> = {};
  const inFlight = new Set<Promise<void>>();
  const fire = (index: number) => {
    const name = slots[index % slots.length] as ClassName;
    const user = free(name);
    const prepared = user ? prepare(name, user, plan, cards) : null;
    if (!user || !prepared) {
      if (index >= warm) skipped[name] = (skipped[name] ?? 0) + 1;
      return;
    }
    user.busy = true;
    const at = Date.now();
    const done = timed(plan, user, prepared.call).then(({ status, ms, bytes }) => {
      user.busy = false;
      if (prepared.draft) cards.release(prepared.draft, status === 200);
      if (index >= warm) samples.push({ name, ms, status, bytes, at });
    });
    inFlight.add(done);
    void done.finally(() => inFlight.delete(done));
  };
  const started = performance.now();
  const issued = await atRate(total, plan, fire);
  const sentFor = (performance.now() - started) / 1000 - plan.warmupSeconds;
  await Promise.all(inFlight);
  return { samples, skipped, issued, measuredSeconds: sentFor };
}
