// @integration — T-322 segments on a migrated DB with the real permission matrix. A consent rule
// drops opted-out contacts; the preview's allowed contacts are exactly the ones the broadcast
// fan-out of that segment version sends to (one audience statement); hostile rule values stay
// data; an analyst previews without phone or email; edits add immutable versions behind If-Match;
// touchpoints target a visible version of their own channel.
import { disableRyukOnWindows, type TestPerson } from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startSegmentStack, type SegmentStack } from './test-support/segments.ts';

disableRyukOnWindows();
let stack: SegmentStack;

beforeAll(async () => {
  stack = await startSegmentStack();
}, 300_000);

afterAll(async () => {
  await stack?.close();
});

interface Preview {
  matched: number;
  allowed: number;
  suppressed: Record<string, number>;
  sample: Record<string, string>[];
}
interface Segment {
  id: string;
  segment_version_id: string;
  current_version: number;
  version: number;
}

const call = (
  who: TestPerson,
  request: { method: 'GET' | 'POST' | 'PATCH'; url: string; payload?: object; ifMatch?: string },
) =>
  stack.app.inject({
    method: request.method,
    url: `/api/v1${request.url}`,
    headers: { ...who.headers, ...(request.ifMatch ? { 'if-match': request.ifMatch } : {}) },
    ...(request.payload ? { payload: request.payload } : {}),
  });

const inTest = { kind: 'field', field: 'email', op: 'contains', value: '@SEG.example' };
const optedIn = { kind: 'consent', channel: 'email', state: 'granted' };

const preview = (who: TestPerson, rules: object[], channel = 'email') =>
  call(who, {
    method: 'POST',
    url: '/marketing/segments/preview',
    payload: { channel, definition: { rules } },
  });
const savedPreview = (who: TestPerson, id: string, version?: number) =>
  call(who, {
    method: 'GET',
    url: `/marketing/segments/${id}/preview${version ? `?version=${version}` : ''}`,
  });
const createSegment = (who: TestPerson, input: { rules: object[]; channel?: string }) =>
  call(who, {
    method: 'POST',
    url: '/marketing/segments',
    payload: {
      business_unit_id: stack.ids.unitA,
      name: 'مشترکان خبرنامه',
      channel: input.channel ?? 'email',
      definition: { match: 'all', rules: input.rules },
    },
  });
const refs = (body: Preview) => body.sample.map((contact) => contact['crm_ref']).sort();

let segment: Segment;

describe('segments', () => {
  it('a consent rule excludes opted-out contacts; preview counts only allowed ones', async () => {
    const { contacts } = stack;
    const everyone = await preview(stack.people.admin, [inTest]);
    expect(everyone.statusCode).toBe(200);
    expect(everyone.json()).toMatchObject({
      matched: 6,
      allowed: 3,
      suppressed: { no_consent: 1, opted_out: 1, no_address: 0, frequency_cap: 1 },
    });

    const created = await createSegment(stack.people.manager, { rules: [inTest, optedIn] });
    expect(created.statusCode).toBe(201);
    expect(created.headers['etag']).toBe('"1"');
    segment = created.json<Segment>();
    const saved = (await savedPreview(stack.people.admin, segment.id)).json<Preview>();
    expect(saved).toMatchObject({
      matched: 4,
      allowed: 3,
      suppressed: { no_consent: 0, opted_out: 0, frequency_cap: 1 },
    });
    expect(refs(saved)).toEqual([contacts.granted, contacts.second, contacts.otherUnit].sort());
  });

  it('the broadcast fan-out of a segment version sends to exactly the previewed contacts', async () => {
    const { people, ids } = stack;
    const before = (await savedPreview(people.admin, segment.id)).json<Preview>();
    const draft = (target: object) =>
      call(people.admin, {
        method: 'POST',
        url: '/channels/broadcasts',
        payload: { account_id: ids.account, subject: 'تخفیف', text: 'سلام', ...target },
      });
    const created = await draft({ segment_version_id: segment.segment_version_id });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      contact_count: before.matched,
      segment_version_id: segment.segment_version_id,
    });
    const id = created.json<{ id: string }>().id;
    const approve = { method: 'POST', url: `/channels/broadcasts/${id}/approve` } as const;
    expect((await call(people.manager, approve)).statusCode).toBe(200);
    expect(await stack.fanOut(id)).toBe(true);

    const { rows } = await stack.pool.query<{ crm_contact_id: string }>(
      `SELECT crm_contact_id FROM chnl.broadcast_recipient
        WHERE broadcast_id = $1 AND status = 'requested' ORDER BY 1`,
      [id],
    );
    expect(rows).toHaveLength(before.allowed);
    expect(rows.map((row) => row.crm_contact_id)).toEqual(refs(before));

    const bale = (await createSegment(people.manager, { rules: [inTest], channel: 'bale' })).json();
    expect((await draft({ segment_version_id: bale.segment_version_id })).json()).toMatchObject({
      status: 422,
      code: 'SEGMENT_CHANNEL_MISMATCH',
    });
    const both = { segment_version_id: segment.segment_version_id, contact_ids: ['7001'] };
    expect((await draft(both)).statusCode).toBe(400);
  });

  it('a hostile rule value is only data', async () => {
    const { people, pool } = stack;
    const values = [`x' OR '1'='1`, `'); DROP TABLE mktg.segment; --`, '%', '_', '\\'];
    for (const value of values)
      for (const op of ['eq', 'contains', 'starts_with']) {
        const response = await preview(people.admin, [{ kind: 'field', field: 'name', op, value }]);
        expect(response.statusCode).toBe(200);
        expect(response.json<Preview>().matched).toBe(0);
      }
    const hostile = [{ kind: 'field', field: 'name', op: 'contains', value: values[1] }];
    const saved = (await createSegment(people.manager, { rules: hostile })).json<Segment>();
    expect((await savedPreview(people.admin, saved.id)).json<Preview>().matched).toBe(0);
    const field = { kind: 'field', field: "title' OR TRUE --", op: 'eq', value: 'x' };
    expect((await preview(people.admin, [field])).statusCode).toBe(400);
    const days = { kind: 'changed', period: { last_days: '1); DROP TABLE mktg.segment; --' } };
    expect((await preview(people.admin, [days])).statusCode).toBe(400);
    const { rows } = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM mktg.segment',
    );
    expect(rows[0]?.count).toBe(3);
  });

  it('an analyst previews without phone or email; other units and edits are refused', async () => {
    const { people, contacts } = stack;
    const analyst = await savedPreview(people.analyst, segment.id);
    expect(analyst.statusCode).toBe(200);
    // Unit-A scope: the unit-B contact is not counted.
    const body = analyst.json<Preview>();
    expect(body).toMatchObject({ matched: 3, allowed: 2 });
    expect(refs(body)).toEqual([contacts.granted, contacts.second].sort());
    for (const contact of body.sample) {
      expect(contact['name']).toBeTruthy();
      expect(contact).not.toHaveProperty('phone');
      expect(contact).not.toHaveProperty('email');
    }
    const draftPreview = (await preview(people.analyst, [inTest])).json<Preview>();
    expect(draftPreview.sample.every((contact) => !('phone' in contact))).toBe(true);
    const admin = (await savedPreview(people.admin, segment.id)).json<Preview>();
    expect(admin.sample.find((contact) => contact['crm_ref'] === contacts.granted)).toMatchObject({
      email: 'granted@seg.example',
      phone: '+989120000000',
    });

    expect((await createSegment(people.analyst, { rules: [inTest] })).statusCode).toBe(403);
    const read = { method: 'GET', url: `/marketing/segments/${segment.id}` } as const;
    expect((await call(people.otherUnit, read)).statusCode).toBe(404);
    expect((await savedPreview(people.otherUnit, segment.id)).statusCode).toBe(404);
    const denied = await stack.pool.query(
      `SELECT 1 FROM logs.audit_event WHERE actor_id = $1 AND outcome = 'denied'`,
      [people.otherUnit.id],
    );
    expect(denied.rowCount).toBe(2);
  });

  it('edits add immutable versions behind If-Match; touchpoints target their channel', async () => {
    const { people, pool, ids, tenant } = stack;
    const url = `/marketing/segments/${segment.id}`;
    const patch = (ifMatch: string, payload: object) =>
      call(people.manager, { method: 'PATCH', url, ifMatch, payload });
    const changed = await patch('"1"', { definition: { rules: [inTest] } });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({ current_version: 2, version: 2 });
    expect(changed.json<Segment>().segment_version_id).not.toBe(segment.segment_version_id);
    expect((await patch('"1"', { name: 'دیر' })).statusCode).toBe(412);
    expect((await patch('"2"', { name: 'همه' })).json()).toMatchObject({
      current_version: 2,
      version: 3,
    });
    const detail = (await call(people.admin, { method: 'GET', url })).json();
    expect(detail.versions.map((version: { number: number }) => version.number)).toEqual([2, 1]);
    expect((await savedPreview(people.admin, segment.id, 1)).json()).toMatchObject({ matched: 4 });
    expect((await savedPreview(people.admin, segment.id)).json()).toMatchObject({ matched: 6 });
    const { rows } = await pool.query<{ event_type: string; aggregate_version: string }>(
      `SELECT event_type, aggregate_version FROM evnt.outbox WHERE aggregate_id = $1
        ORDER BY aggregate_version`,
      [segment.id],
    );
    expect(rows.map((row) => `${row.event_type}@${row.aggregate_version}`)).toEqual([
      'marketing.segment.created.v1@1',
      'marketing.segment.updated.v1@2',
      'marketing.segment.updated.v1@3',
    ]);
    await expect(
      pool.query(`UPDATE mktg.segment_version SET channel = 'bale' WHERE segment_id = $1`, [
        segment.id,
      ]),
    ).rejects.toThrow(/permission denied/);

    const campaign = await pool.query<{ id: string }>(
      `WITH w AS (INSERT INTO mktg.workspace (tenant_id, business_unit_id, name, owner_id,
                   starts_at, ends_at) VALUES ($1, $2, 'نوروز', $3, now(), now() + interval '30 days')
                  RETURNING id)
       INSERT INTO mktg.campaign (tenant_id, business_unit_id, workspace_id, owner_id, name,
         starts_at, ends_at)
       SELECT $1, $2, w.id, $3, 'خبرنامه', now(), now() + interval '30 days' FROM w RETURNING id`,
      [tenant, ids.unitA, people.manager.id],
    );
    const touchpoint = (channel: string, version: string) =>
      call(people.manager, {
        method: 'POST',
        url: `/campaigns/${campaign.rows[0]?.id}/touchpoints`,
        payload: { channel, segment_version_id: version },
      });
    const first = segment.segment_version_id;
    expect((await touchpoint('email', first)).json()).toMatchObject({ segment_version_id: first });
    expect((await touchpoint('bale', first)).json()).toMatchObject({
      code: 'SEGMENT_CHANNEL_MISMATCH',
    });
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect((await touchpoint('email', unknown)).json()).toMatchObject({
      code: 'UNKNOWN_SEGMENT_VERSION',
    });
  });
});
