// @integration — T-540 API for the lead pages on real Corteza: a lead's score reasons come from the
// active scoring rules; the merge history lists merges and rollbacks of the kept lead in scope;
// the assignee list holds the active people of the caller's teams and needs `crm.lead.assign`.
import {
  activateVersion,
  CATALOG,
  insertVersion,
  LEAD_SCORING_KEY,
  settingRef,
} from '@lavin/settings';
import { disableRyukOnWindows } from '@lavin/test-kit';
import { afterAll, describe, expect, it } from 'vitest';
import { startCrmApi, type Json } from './test-support/crm.ts';

disableRyukOnWindows();
const api = await startCrmApi();
const { call, denied, people, pool, tenant } = api;
afterAll(() => api.stop(), 120_000);

const lead = async (body: Json) => {
  const created = await call(people.managerA, 'POST /leads', { source: 'phone', ...body });
  expect(created.status).toBe(201);
  return String(created.body['id']);
};

async function activateScoring(value: unknown) {
  const definition = CATALOG.find((item) => item.key === LEAD_SCORING_KEY);
  if (!definition) throw new Error('scoring setting missing');
  const ref = settingRef(definition, tenant, 'prod');
  const client = await pool.connect();
  try {
    const version = await insertVersion(client, ref, {
      value,
      actorId: people.managerA.id,
      status: 'draft',
    });
    await activateVersion(client, ref, version.id, { from: 'draft', replaced: 'superseded' });
  } finally {
    client.release();
  }
}

describe('T-540 lead page API', () => {
  it('explains the score with the base and the matching rules of the active version', async () => {
    const id = await lead({ full_name: 'سارا کریمی' });
    const before = await call(people.managerA, `GET /leads/${id}`);
    expect(before.body).toMatchObject({ score_base: null, score_reasons: [] });
    await activateScoring({
      base: 10,
      rules: [
        { field: 'source', equals: 'phone', points: 20 },
        { field: 'source', equals: 'website', points: 30 },
        { field: 'status', equals: 'new', points: 5 },
      ],
      checks: [{ source: 'phone', status: 'new', expected: 35 }],
    });
    const after = await call(people.managerA, `GET /leads/${id}`);
    expect(after.body['score_base']).toBe(10);
    expect(after.body['score_reasons']).toEqual([
      { field: 'source', equals: 'phone', points: 20 },
      { field: 'status', equals: 'new', points: 5 },
    ]);
    const list = await call(people.managerA, 'GET /leads');
    expect((list.body['items'] as Json[])[0]).not.toHaveProperty('score_reasons');
  });

  it('lists merges and rollbacks of the kept lead; out of scope is 404 and audited', async () => {
    const kept = await lead({ full_name: 'رضا نوری', phone: '09351112233' });
    const duplicate = await lead({ full_name: 'رضا نوری', phone: '+989351112233' });
    const empty = await call(people.managerA, `GET /leads/${kept}/merges`);
    expect(empty.body).toEqual({ items: [] });
    const merged = await call(people.managerA, `POST /leads/${kept}/merge`, {
      duplicate_ids: [duplicate],
      field_resolution: {},
    });
    expect(merged.status).toBe(200);
    const mergeId = String(merged.body['merge_id']);
    const history = await call(people.managerA, `GET /leads/${kept}/merges`);
    expect(history.body['items']).toEqual([
      expect.objectContaining({
        id: mergeId,
        status: 'merged',
        merged_lead_ids: [duplicate],
        merged_by: people.managerA.id,
        merged_by_name: expect.any(String),
        rolled_back_by: null,
      }),
    ]);
    await call(people.managerA, `POST /leads/merges/${mergeId}/rollback`);
    const undone = await call(people.managerA, `GET /leads/${kept}/merges`);
    expect(undone.body['items']).toEqual([
      expect.objectContaining({ status: 'rolled_back', rolled_back_by: people.managerA.id }),
    ]);
    expect((await call(people.managerB, `GET /leads/${kept}/merges`)).status).toBe(404);
    expect(await denied(people.managerB, 'crm.lead.view')).toBeGreaterThan(0);
  });

  it("lists the caller's team for assignment; an agent without crm.lead.assign gets 403", async () => {
    const listed = await call(people.managerA, 'GET /crm/assignees');
    expect(listed.status).toBe(200);
    const ids = (listed.body['items'] as Json[]).map((item) => item['id']);
    expect(ids).toEqual(
      expect.arrayContaining([people.managerA.id, people.agentA.id, people.outsider.id]),
    );
    expect(ids).not.toContain(people.managerB.id);
    expect((listed.body['items'] as Json[])[0]).toEqual({
      id: expect.any(String),
      name: expect.any(String),
    });
    expect((await call(people.agentA, 'GET /crm/assignees')).status).toBe(403);
  });
});
