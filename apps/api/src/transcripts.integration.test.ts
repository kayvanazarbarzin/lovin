// @integration — T-518 transcripts and subtitles (CNT-011) on the API, with the real AI gateway on
// the real local model (Ollama qwen2.5:7b). A person's transcript of a video exports as SRT and
// WebVTT that parse back into cues whose times match its segments (a long segment split inside its
// own span, ≤ 2 lines of ≤ 42 characters, RLM around Persian lines); a stale save is refused (412).
// A translation keeps the segment times, is stored as unreviewed AI output with its provenance, and
// can be neither exported nor burned in until a person saves a version of their own; a rewrite is an
// unreviewed version likewise. A sales agent (view only) can neither add one nor start any action on
// it (403); a writer of another unit sees neither the asset's transcripts nor a transcript and
// reaches none of its actions (404): no job, version or translation is made.
import {
  createPerson,
  createTestIssuer,
  disableRyukOnWindows,
  type TestPerson,
} from '@lavin/test-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contentRoutes } from './modules/content/index.ts';
import { activatePrompt, startAssistStack, type AssistStack } from './test-support/assist.ts';

disableRyukOnWindows();
const issuer = await createTestIssuer();
let stack: AssistStack;
const people = {} as Record<'writer' | 'agent' | 'outsider', TestPerson>;
const ids = { unit: '', other: '', video: '', translate: '' };
type Json = Record<string, unknown>;
interface Segment {
  start: number;
  end: number;
  text: string;
}
const RLM = '\u200F';

const SEGMENTS: Segment[] = [
  { start: 0.5, end: 3.25, text: 'سلام، به آموزش لاوین خوش آمدید.' },
  {
    start: 4,
    end: 16,
    text:
      'در این ویدئو نشان می‌دهیم که فروشندگان چطور پیگیری مشتریان را زمان‌بندی می‌کنند ' +
      'و گزارش هفتگی فروش را از داشبورد لاوین می‌گیرند.',
  },
  { start: 17.5, end: 20, text: 'از همراهی شما سپاسگزاریم.' },
];

async function seed() {
  const one = async (sql: string, values: unknown[]) =>
    String((await stack.pool.query<{ id: string }>(sql, values)).rows[0]?.id);
  ids.unit = await one('SELECT id FROM orgs.business_unit WHERE tenant_id = $1', [stack.tenant]);
  ids.other = await one(
    "INSERT INTO orgs.business_unit (tenant_id, name) VALUES ($1, 'دو') RETURNING id",
    [stack.tenant],
  );
  const person = (role: string, unit: string) =>
    createPerson(stack.pool, issuer, {
      tenantId: stack.tenant,
      role,
      businessUnitId: unit,
      scope: { type: 'business_unit', id: unit },
    });
  people.writer = await person('content_creator', ids.unit);
  people.agent = await person('sales_agent', ids.unit);
  people.outsider = await person('content_creator', ids.other);
  await stack.pool.query(
    `INSERT INTO conf.value (key, tenant_id, environment, value, version, status, actor_id, activated_at)
     VALUES ('feature.content.transcripts', $1, 'prod', 'true', 1, 'active', $2, now())`,
    [stack.tenant, people.writer.id],
  );
  ids.video = await one(
    `INSERT INTO cntn.asset (tenant_id, business_unit_id, kind, title, owner_id)
     VALUES ($1, $2, 'video', 'آموزش', $3) RETURNING id`,
    [stack.tenant, ids.unit, people.writer.id],
  );
  await stack.pool.query(
    `INSERT INTO cntn.asset_version (tenant_id, asset_id, number, object_key, file_name, file_type,
       media_type, size_bytes, scan_status, created_by)
     VALUES ($1, $2, 1, 'x/video', 'آموزش.webm', 'webm', 'video/webm', 1000, 'clean', $3)`,
    [stack.tenant, ids.video, people.writer.id],
  );
}

beforeAll(async () => {
  stack = await startAssistStack(issuer, ({ pool, audit, gateway }) => [
    contentRoutes({ pool, audit, gateway }),
  ]);
  await seed();
  const rules =
    'You work on video subtitles. Every input line starts with its number and "|". Answer with ' +
    'the same numbers, one output line for each input line, in the form "N| text", and nothing else.';
  ids.translate = await activatePrompt(stack, 'content.translate', rules);
  await activatePrompt(stack, 'content.rewrite', rules);
}, 900_000);

afterAll(async () => {
  await stack?.stop();
}, 120_000);

async function call(input: { who: TestPerson; url: string; payload?: object; ifMatch?: string }) {
  const reply = await stack.app.inject({
    method: input.payload || input.ifMatch ? 'POST' : 'GET',
    url: `/api/v1${input.url}`,
    headers: { ...input.who.headers, ...(input.ifMatch ? { 'if-match': input.ifMatch } : {}) },
    ...(input.payload ? { payload: input.payload } : {}),
  });
  return { status: reply.statusCode, text: reply.body, json: () => reply.json() as Json };
}

const create = async (segments: Segment[] = SEGMENTS) => {
  const reply = await call({
    who: people.writer,
    url: `/assets/${ids.video}/transcripts`,
    payload: { segments },
  });
  expect(reply.status, reply.text).toBe(201);
  return reply.json();
};

const seconds = (stamp: string) => {
  const [hours, minutes, rest] = stamp.split(':');
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(rest?.replace(',', '.'));
};

/** The cues of an SRT or WebVTT file: times and lines without their RLM marks. */
function parseCues(text: string, format: 'srt' | 'vtt') {
  const blocks = text.trim().split(/\n\n+/);
  if (format === 'vtt') expect(blocks.shift()).toBe('WEBVTT');
  return blocks.map((block, index) => {
    const lines = block.split('\n');
    if (format === 'srt') expect(lines.shift()).toBe(String(index + 1));
    const match = /^(\d\d:\d\d:\d\d[.,]\d{3}) --> (\d\d:\d\d:\d\d[.,]\d{3})$/.exec(lines[0] ?? '');
    expect(match, block).not.toBeNull();
    for (const line of lines.slice(1))
      if (/[آ-ی]/u.test(line)) expect(line.startsWith(RLM)).toBe(true);
    const text = lines.slice(1).map((line) => line.replaceAll(RLM, ''));
    return { start: seconds(match?.[1] ?? ''), end: seconds(match?.[2] ?? ''), lines: text };
  });
}

/** Every segment is covered by consecutive cues from its start to its end holding its words. */
function expectCuesMatch(cues: ReturnType<typeof parseCues>, segments: Segment[]) {
  let next = 0;
  for (const segment of segments) {
    const own = [];
    while (next < cues.length && (own.at(-1)?.end ?? -1) !== segment.end) own.push(cues[next++]);
    expect(own[0]?.start).toBeCloseTo(segment.start, 3);
    expect(own.at(-1)?.end).toBeCloseTo(segment.end, 3);
    for (const [index, cue] of own.entries()) {
      expect(cue?.lines.length).toBeLessThanOrEqual(2);
      for (const line of cue?.lines ?? []) expect(line.length).toBeLessThanOrEqual(42);
      if (index > 0) expect(cue?.start).toBe(own[index - 1]?.end);
    }
    expect(own.flatMap((cue) => cue?.lines ?? []).join(' ')).toBe(segment.text);
  }
  expect(next).toBe(cues.length);
}

const exportAs = (id: string, format: 'srt' | 'vtt') =>
  call({ who: people.writer, url: `/transcripts/${id}/subtitles?format=${format}` });

describe('T-518 transcripts and subtitles', () => {
  it('exports SRT and WebVTT whose cues match the segment times; a stale save is refused', async () => {
    const transcript = await create();
    expect(transcript).toMatchObject({ origin: 'person', reviewed: true, current_version: 1 });
    const id = String(transcript['id']);
    for (const format of ['srt', 'vtt'] as const) {
      const reply = await exportAs(id, format);
      expect(reply.status, reply.text).toBe(200);
      const cues = parseCues(reply.text, format);
      expect(cues.length).toBeGreaterThan(SEGMENTS.length);
      expectCuesMatch(cues, SEGMENTS);
    }
    const edited = SEGMENTS.map((segment, index) =>
      index === 0 ? { ...segment, text: 'سلام دوستان، به آموزش لاوین خوش آمدید.' } : segment,
    );
    const url = `/transcripts/${id}/versions`;
    const saved = await call({
      who: people.writer,
      url,
      payload: { segments: edited },
      ifMatch: '"1"',
    });
    expect(saved.status, saved.text).toBe(201);
    expect(saved.json()).toMatchObject({ current_version: 2, version: 2, origin: 'person' });
    const stale = await call({
      who: people.writer,
      url,
      payload: { segments: SEGMENTS },
      ifMatch: '"1"',
    });
    expect(stale.status).toBe(412);
    expectCuesMatch(parseCues((await exportAs(id, 'vtt')).text, 'vtt'), edited);
  });

  it('a translation keeps the times and cannot be attached before a person reviews it', async () => {
    const source = await create();
    const url = `/transcripts/${String(source['id'])}/translate`;
    const reply = await call({ who: people.writer, url, payload: { language: 'en' } });
    expect(reply.status, reply.text).toBe(201);
    const translated = reply.json();
    expect(translated).toMatchObject({
      language: 'en',
      source_id: source['id'],
      origin: 'ai',
      reviewed: false,
      current_version: 1,
    });
    const ai = translated['ai'] as { trace_ids: string[] } & Json;
    expect(ai).toMatchObject({
      mode: 'translate',
      prompt_key: 'content.translate',
      source_version: 1,
    });
    expect(ai['model_version']).not.toBe('');
    const trace = await stack.pool.query<{ prompt_version_id: string }>(
      'SELECT prompt_version_id FROM aiml.response_trace WHERE id = $1',
      [ai.trace_ids[0]],
    );
    expect(trace.rows[0]?.prompt_version_id).toBe(ids.translate);
    const segments = translated['segments'] as Segment[];
    console.log(JSON.stringify(segments.map((segment) => segment.text)));
    expect(segments.map(({ start, end }) => [start, end])).toEqual(
      SEGMENTS.map(({ start, end }) => [start, end]),
    );
    for (const segment of segments) expect(segment.text).toMatch(/[A-Za-z]{2}/);
    const id = String(translated['id']);
    for (const format of ['srt', 'vtt'] as const) {
      const refused = await exportAs(id, format);
      expect(refused.status).toBe(409);
      expect(refused.json()['code']).toBe('TRANSCRIPT_NOT_REVIEWED');
    }
    const burn = await call({ who: people.writer, url: `/transcripts/${id}/burn-in`, payload: {} });
    expect(burn.status).toBe(409);
    const again = await call({
      who: people.writer,
      url: `/transcripts/${id}/translate`,
      payload: { language: 'fa' },
    });
    expect(again.status).toBe(409);
    const reviewed = await call({
      who: people.writer,
      url: `/transcripts/${id}/versions`,
      payload: { segments: segments.map(({ start, end, text }) => ({ start, end, text })) },
      ifMatch: `"${String(translated['version'])}"`,
    });
    expect(reviewed.status, reviewed.text).toBe(201);
    expect(reviewed.json()).toMatchObject({ origin: 'person', reviewed: true, current_version: 2 });
    expect((await exportAs(id, 'srt')).status).toBe(200);
    const queued = await call({
      who: people.writer,
      url: `/transcripts/${id}/burn-in`,
      payload: {},
    });
    expect(queued.status, queued.text).toBe(202);
    expect(queued.json()).toMatchObject({ kind: 'burn_in', params: { transcript_version: 2 } });
  }, 900_000);

  it('a rewrite is an unreviewed version of the same transcript', async () => {
    const short = SEGMENTS.filter((_, index) => index !== 1);
    const source = await create(short);
    const url = `/transcripts/${String(source['id'])}/rewrite`;
    expect((await call({ who: people.writer, url, ifMatch: '"7"' })).status).toBe(412);
    const reply = await call({ who: people.writer, url, ifMatch: '"1"' });
    expect(reply.status, reply.text).toBe(201);
    const rewritten = reply.json();
    expect(rewritten).toMatchObject({ origin: 'ai', reviewed: false, current_version: 2 });
    const segments = rewritten['segments'] as Segment[];
    console.log(JSON.stringify(segments.map((segment) => segment.text)));
    expect(segments.map(({ start, end }) => [start, end])).toEqual(
      short.map(({ start, end }) => [start, end]),
    );
    for (const segment of segments) expect(segment.text).not.toMatch(/[يك۰-۹]/u);
    expect((await exportAs(String(source['id']), 'vtt')).status).toBe(409);
  }, 900_000);

  it('a view-only role cannot add a transcript and another unit sees none', async () => {
    const transcript = await create();
    const id = String(transcript['id']);
    const add = await call({
      who: people.agent,
      url: `/assets/${ids.video}/transcripts`,
      payload: { segments: SEGMENTS },
    });
    expect(add.status).toBe(403);
    expect((await call({ who: people.agent, url: `/transcripts/${id}` })).status).toBe(200);
    expect((await call({ who: people.outsider, url: `/transcripts/${id}` })).status).toBe(404);
    const list = await call({ who: people.outsider, url: `/assets/${ids.video}/transcripts` });
    expect(list.status).toBe(404);
    const saved = await call({
      who: people.outsider,
      url: `/transcripts/${id}/versions`,
      payload: { segments: SEGMENTS },
      ifMatch: '"1"',
    });
    expect(saved.status).toBe(404);
  });

  it('another unit reaches no transcript action and a view-only role starts none', async () => {
    const id = String((await create())['id']);
    const jobs = async () =>
      (
        await stack.pool.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM cntn.media_job WHERE asset_id = $1',
          [ids.video],
        )
      ).rows[0]?.count;
    const before = await jobs();
    const actions = [
      { url: `/transcripts/${id}/subtitles?format=srt` },
      { url: `/transcripts/${id}/burn-in`, payload: {} },
      { url: `/transcripts/${id}/translate`, payload: { language: 'en' } },
      { url: `/transcripts/${id}/rewrite`, ifMatch: '"1"' },
      { url: `/assets/${ids.video}/transcripts/generate`, payload: {} },
    ];
    for (const action of actions)
      expect((await call({ who: people.outsider, ...action })).status, action.url).toBe(404);
    for (const action of actions.slice(1))
      expect((await call({ who: people.agent, ...action })).status, action.url).toBe(403);
    expect(await jobs()).toBe(before);
    const versions = await stack.pool.query(
      'SELECT 1 FROM cntn.transcript WHERE source_id = $1 OR (id = $1 AND current_version > 1)',
      [id],
    );
    expect(versions.rowCount).toBe(0);
  });
});
