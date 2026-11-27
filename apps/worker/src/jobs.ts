// The worker's jobs (ADR-002 §5, ADR-001 §4): engine `lavin_outbox` → evnt.outbox, evnt.outbox →
// NATS, the API modules' consumers (inbox-deduplicated) and the Corteza projection. Every job
// reports to the health registry; stopping a job lets its current batch finish.
import { backgroundConsumers } from '@lavin/api';
import {
  syncEntity,
  type CortezaClient,
  type CrmEntity,
  type CrmRepository,
} from '@lavin/crm-adapter';
import {
  consume,
  jetStreamPublisher,
  startRelay,
  type EventBus,
  type EventHandler,
  type Running,
} from '@lavin/events';
import { relayEngineEvents, type FlowableClient } from '@lavin/workflow-facade';
import type pg from 'pg';
import type { Health } from './health.ts';
import { startLoop, type Outcome } from './loop.ts';

export interface Resources {
  tenantId: string;
  lavin: pg.Pool;
  /** Flowable engine database; null keeps the engine relay off. */
  engine: pg.Pool | null;
  bus: EventBus;
  flowable: FlowableClient | null;
  crm: { client: CortezaClient; repository: CrmRepository } | null;
  pollMs: number;
}

const ENGINE_BATCH = 100;
const CRM_POLL_MS = 500;
const CRM_ENTITIES: CrmEntity[] = ['lead', 'account', 'contact', 'deal'];

function engineRelay(resources: Resources, health: Health): Running | null {
  const { engine, lavin, tenantId } = resources;
  if (!engine) return null;
  return startLoop({
    step: async () =>
      (await relayEngineEvents(engine, lavin, tenantId, ENGINE_BATCH)) === ENGINE_BATCH,
    idleMs: resources.pollMs,
    report: health.reporter('engine-relay'),
  });
}

function outboxRelay(resources: Resources, health: Health): Promise<Running> {
  const report = health.reporter('outbox-relay');
  return startRelay({
    pool: resources.lavin,
    publish: jetStreamPublisher(resources.bus.js),
    onError: (error) => report({ ok: false, error }),
    onBatch: (result) => {
      if (!result.failed) report({ ok: true });
    },
  });
}

function tracked(handler: EventHandler, report: (outcome: Outcome) => void): EventHandler {
  return async (event, tx) => {
    try {
      await handler(event, tx);
      report({ ok: true });
    } catch (error) {
      report({ ok: false, error });
      throw error; // consume() naks with backoff, then dead-letters
    }
  };
}

function consumers(resources: Resources, health: Health): Promise<Running[]> {
  return Promise.all(
    backgroundConsumers(resources.flowable).map((definition) =>
      consume({
        bus: resources.bus,
        pool: resources.lavin,
        consumer: definition.consumer,
        eventTypes: definition.eventTypes,
        handler: tracked(definition.handler, health.reporter(definition.consumer)),
      }),
    ),
  );
}

function crmProjector(resources: Resources, health: Health): Running | null {
  const { crm, lavin } = resources;
  if (!crm) return null;
  return startLoop({
    step: async () => {
      for (const entity of CRM_ENTITIES)
        await syncEntity(crm.client, crm.repository, lavin, entity);
      return false;
    },
    idleMs: CRM_POLL_MS,
    report: health.reporter('crm-projector'),
  });
}

export async function startJobs(resources: Resources, health: Health): Promise<Running[]> {
  const jobs = [
    engineRelay(resources, health),
    await outboxRelay(resources, health),
    ...(await consumers(resources, health)),
    crmProjector(resources, health),
  ];
  return jobs.filter((job): job is Running => job !== null);
}
